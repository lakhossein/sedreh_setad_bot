#!/usr/bin/env python3
"""One persistent libcurl connection cache/IPC lane; emits no credentials."""
import ctypes as C
import ctypes.util
import json
import os
import re
import sys
import time

API = 'https://tapi.bale.ai'
METHODS = {'getMe', 'getWebhookInfo', 'getUpdates', 'sendMessage', 'editMessageText', 'answerCallbackQuery'}
MAX_INPUT = 192 * 1024
MAX_PAYLOAD = 32 * 1024
MAX_RESPONSE = 1024 * 1024
MAX_ID = 2 ** 53 - 1
WRITER = C.CFUNCTYPE(C.c_size_t, C.c_void_p, C.c_size_t, C.c_size_t, C.c_void_p)
SEEK = C.CFUNCTYPE(C.c_int, C.c_void_p, C.c_longlong, C.c_int)
MUTATING = {'sendMessage', 'editMessageText', 'answerCallbackQuery'}


class CurlLane:
    def __init__(self, token):
        if not re.fullmatch(r'(?:[0-9]{1,32}:[A-Za-z0-9_-]{1,180}|hsurr:[A-Za-z0-9_-]{1,180})', token):
            raise ValueError('invalid-token')
        self.token = token
        c = C.CDLL(ctypes.util.find_library('curl') or 'libcurl.so.4')
        c.curl_global_init.argtypes = [C.c_long]
        c.curl_global_init.restype = C.c_int
        c.curl_global_cleanup.argtypes = []
        c.curl_global_cleanup.restype = None
        c.curl_easy_init.argtypes = []
        c.curl_easy_init.restype = C.c_void_p
        for f in (c.curl_easy_reset, c.curl_easy_cleanup):
            f.argtypes = [C.c_void_p]
            f.restype = None
        c.curl_easy_perform.argtypes = [C.c_void_p]
        c.curl_easy_perform.restype = C.c_int
        # These libcurl functions are variadic. Specify only the fixed arguments.
        c.curl_easy_setopt.argtypes = [C.c_void_p, C.c_int]
        c.curl_easy_setopt.restype = C.c_int
        c.curl_easy_getinfo.argtypes = [C.c_void_p, C.c_int]
        c.curl_easy_getinfo.restype = C.c_int
        c.curl_slist_append.argtypes = [C.c_void_p, C.c_char_p]
        c.curl_slist_append.restype = C.c_void_p
        c.curl_slist_free_all.argtypes = [C.c_void_p]
        c.curl_slist_free_all.restype = None
        if c.curl_global_init(3) != 0:
            raise RuntimeError('curl-init')
        self.c = c
        self.h = c.curl_easy_init()
        if not self.h:
            c.curl_global_cleanup()
            raise RuntimeError('curl-handle')

    def close(self):
        if self.h:
            self.c.curl_easy_cleanup(self.h)
            self.h = None
            self.c.curl_global_cleanup()

    def post(self, method, payload, timeout_ms):
        if method not in METHODS:
            raise ValueError('method-denied')
        packet = json.dumps(payload, ensure_ascii=False, allow_nan=False,
                            separators=(',', ':')).encode('utf-8')
        if len(packet) > MAX_PAYLOAD:
            raise ValueError('payload-limit')
        response = bytearray()
        offset = 0

        @WRITER
        def read(ptr, size, nmemb, _userdata):
            nonlocal offset
            count = min(size * nmemb, len(packet) - offset)
            try:
                if count:
                    C.memmove(ptr, packet[offset:offset + count], count)
                    offset += count
            except Exception:
                return 0x10000000  # CURL_READFUNC_ABORT
            return count

        @SEEK
        def no_rewind(_userdata, position, origin):
            # libcurl can recover a stale connection itself. Never let it issue a
            # second copy of a write body if bytes have already left this callback.
            return 0 if offset == position == 0 and origin == os.SEEK_SET else 1

        @WRITER
        def write(ptr, size, nmemb, _userdata):
            count = size * nmemb
            if count > MAX_RESPONSE - len(response):
                return 0
            try:
                response.extend(C.string_at(ptr, count))
            except Exception:
                return 0
            return count

        c, h = self.c, self.h
        c.curl_easy_reset(h)  # resets options, not cached connections
        headers = None
        data = C.create_string_buffer(packet)
        url = f'{API}/bot{self.token}/{method}'.encode('ascii')

        def opt(option, value):
            if c.curl_easy_setopt(h, option, value) != 0:
                raise RuntimeError('curl-option')

        def number(option, value):
            opt(option, C.c_long(value))

        try:
            for header in (b'Content-Type: application/json', b'Accept: application/json'):
                added = c.curl_slist_append(headers, header)
                if not added:
                    raise RuntimeError('curl-header')
                headers = added
            opt(10002, C.c_char_p(url))               # URL
            proxy = (os.environ.get('HTTPS_PROXY') or os.environ.get('https_proxy')
                     or os.environ.get('ALL_PROXY') or os.environ.get('all_proxy'))
            if proxy:
                # libcurl does not read proxy env vars itself; on hosts where
                # egress goes through a proxy this is the only route out.
                opt(10004, C.c_char_p(os.fsencode(proxy)))  # PROXY
            number(47, 1)                            # POST
            if method in MUTATING:
                opt(20012, read)                     # READFUNCTION
                opt(20167, no_rewind)                # SEEKFUNCTION
            else:
                opt(10015, C.cast(data, C.c_void_p))  # POSTFIELDS
            number(60, len(packet))                   # POSTFIELDSIZE
            opt(10023, C.c_void_p(headers))           # HTTPHEADER
            opt(20011, write)                        # WRITEFUNCTION
            number(99, 1)                            # NOSIGNAL
            number(155, timeout_ms)                  # TIMEOUT_MS
            number(156, min(10000, timeout_ms))       # CONNECTTIMEOUT_MS
            number(52, 0)                            # FOLLOWLOCATION
            number(64, 1)                            # SSL_VERIFYPEER
            number(81, 2)                            # SSL_VERIFYHOST
            number(213, 1)                           # TCP_KEEPALIVE
            number(214, 15)                          # TCP_KEEPIDLE
            number(215, 10)                          # TCP_KEEPINTVL
            ca = os.environ.get('CURL_CA_BUNDLE') or os.environ.get('SSL_CERT_FILE')
            if ca:
                opt(10065, C.c_char_p(os.fsencode(ca)))  # CAINFO
            elif os.environ.get('SSL_CERT_DIR'):
                opt(10097, C.c_char_p(os.fsencode(os.environ['SSL_CERT_DIR'])))  # CAPATH
            started = time.monotonic()
            result = c.curl_easy_perform(h)
            elapsed_ms = round(1000 * (time.monotonic() - started), 2)
            if result != 0:  # including ambiguous timeout/write: don't resubmit
                return {'error': 'transfer-failed'}
            status, connects = C.c_long(), C.c_long()
            if (c.curl_easy_getinfo(h, 0x200002, C.byref(status)) != 0 or
                    c.curl_easy_getinfo(h, 0x20001A, C.byref(connects)) != 0):
                return {'error': 'receipt-unavailable'}
            if not 200 <= status.value <= 599 or 300 <= status.value < 400:
                return {'error': 'unexpected-http'}
            # Don't return arbitrary HTML/error body from upstream. Bale needs only status.
            body = response.decode('utf-8') if 200 <= status.value < 300 else ''
            return {'status': status.value, 'body': body,
                    'newConnections': connects.value, 'elapsedMs': elapsed_ms}
        finally:
            # Drop borrowed callback/header/data pointers before they go out of scope.
            c.curl_easy_reset(h)
            if headers:
                c.curl_slist_free_all(headers)


def handle(lane, line):
    req_id = None
    try:
        request = json.loads(line)
        if not isinstance(request, dict):
            raise ValueError()
        candidate = request['id']
        if type(candidate) is not int or not 1 <= candidate <= MAX_ID:
            raise ValueError()
        req_id = candidate
        method = request['method']
        payload = request['payload']
        timeout_ms = request['timeoutMs']
        if (not isinstance(method, str) or method not in METHODS or
                not isinstance(payload, dict) or type(timeout_ms) is not int or
                not 1 <= timeout_ms <= 120000):
            raise ValueError()
    except (ValueError, KeyError, TypeError, UnicodeError):
        return {'id': req_id, 'error': 'invalid-request'}
    try:
        return {'id': req_id, **lane.post(method, payload, timeout_ms)}
    except Exception:
        return {'id': req_id, 'error': 'transfer-failed'}


def main():
    try:
        lane = CurlLane(os.environ.get('BALE_TOKEN', ''))
    except Exception:
        return 1
    try:
        stdin, stdout = sys.stdin.buffer, sys.stdout.buffer
        while True:
            line = stdin.readline(MAX_INPUT + 1)
            if not line:
                return 0
            if len(line) > MAX_INPUT or not line.endswith(b'\n'):
                return 1
            result = handle(lane, line)
            stdout.write((json.dumps(result, ensure_ascii=True, separators=(',', ':')) +
                          '\n').encode('ascii'))
            stdout.flush()
    except (BrokenPipeError, OSError):
        return 1
    finally:
        lane.close()


if __name__ == '__main__':
    sys.exit(main())
