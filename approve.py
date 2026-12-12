"""Browser adapter. Config values must be verified in the company's own panel."""
import json
import os
import re
import sys
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

HOST='attendance.finto.ir'

def fail(label):
    raise RuntimeError(label)

def same_site(url):
    u=urlparse(url)
    return u.scheme=='https' and u.netloc==HOST

def exact(scope,text):
    if not isinstance(text,str) or not text.strip():
        fail('empty-verification-label')
    loc=scope.get_by_text(text,exact=True)
    if loc.count()!=1 or not loc.is_visible():
        fail('unverified-ui-text')
    return loc

def equal_selector(scope, sel, text):
    loc=scope.locator(sel)
    if loc.count()!=1 or not loc.is_visible() or loc.inner_text().strip()!=text:
        fail('unverified-row')
    return loc

def row_for(page, cfg, req_id, selector):
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,100}',req_id):
        fail('invalid-id')
    if not re.fullmatch(r'data-[a-z0-9-]+',cfg['row_id_attribute']):
        fail('invalid-attribute')
    row=page.locator(selector).and_(page.locator(f'[{cfg["row_id_attribute"]}="{req_id}"]'))
    if row.count()!=1 or not row.is_visible(): fail('no-unique-row')
    return row

def require_identity(scope,cfg,req):
    equal_selector(scope,cfg['title_selector'],req['title'].strip())
    equal_selector(scope,cfg['code_selector'],str(req['person']['personnel_code']))
    equal_selector(scope,cfg['pending_selector'],cfg['pending_text'])

def approve(page,cfg,req):
    if (not same_site(cfg['url']) or not cfg['company_text'] or
        '{id}' in cfg['url'] or cfg['pending_text']==cfg['approved_text']):
        fail('unverified-config')
    page.goto(cfg['url'],wait_until='domcontentloaded')
    page.get_by_text(cfg['company_text'],exact=True).first.wait_for(timeout=12000)
    if not same_site(page.url): fail('session-or-host')
    exact(page,cfg['company_text'])
    row= row_for(page,cfg,req['id'],cfg['row_selector'])
    require_identity(row,cfg,req)
    button=row.get_by_role('button',name=cfg['approve_button'],exact=True)
    if button.count()!=1 or not button.is_visible() or not button.is_enabled(): fail('approval-disabled')
    # Only configured non-leave work categories reach this adapter; repeat an
    # independent visible-text check before the only request-changing click.
    if 'مرخص' in req['title']: fail('leave')
    button.click()
    if not same_site(page.url): fail('unexpected-navigation')
    if cfg.get('confirm_dialog_name'):
        dialog=page.get_by_role('dialog',name=cfg['confirm_dialog_name'],exact=True)
        dialog.wait_for(timeout=5000)
        if dialog.count()!=1: fail('ambiguous-dialog')
        exact(dialog,req['title'].strip())
        exact(dialog,str(req['person']['personnel_code']))
        done=dialog.get_by_role('button',name=cfg['confirm_button'],exact=True)
        if done.count()!=1 or not done.is_enabled(): fail('ambiguous-confirmation')
        done.click()
    if not same_site(page.url): fail('unexpected-navigation')
    # Require target-specific persisted status, not a toast or disappearance.
    page.reload(wait_until='domcontentloaded')
    page.get_by_text(cfg['company_text'],exact=True).first.wait_for(timeout=12000)
    if not same_site(page.url): fail('unexpected-navigation')
    exact(page,cfg['company_text'])
    row=row_for(page,cfg,req['id'],cfg['row_selector'])
    equal_selector(row,cfg['title_selector'],req['title'].strip())
    equal_selector(row,cfg['code_selector'],str(req['person']['personnel_code']))
    equal_selector(row,cfg['pending_selector'],cfg['approved_text'])

def main():
    mode=sys.argv[1]
    with open(os.environ['FINTO_UI_CONFIG'],encoding='utf-8') as f:
        cfg=json.load(f)
    if not same_site(cfg['url']): fail('wrong-site')
    path=os.environ['FINTO_UI_SESSION']
    with sync_playwright() as p:
        browser=p.chromium.launch(headless=mode!='login')
        if mode=='login':
            ctx=browser.new_context()
            page=ctx.new_page()
            page.goto('https://attendance.finto.ir/login')
            input('پس از ورود به پنل و دیدن نام شرکت Enter بزنید: ')
            page.goto(cfg['url'],wait_until='domcontentloaded')
            page.get_by_text(cfg['company_text'],exact=True).first.wait_for(timeout=12000)
            if not same_site(page.url): fail('logged-out')
            exact(page,cfg['company_text'])
            fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_TRUNC,0o600)
            try:
                os.fchmod(fd,0o600)
                with os.fdopen(fd,'w',encoding='utf-8') as f: json.dump(ctx.storage_state(),f)
            except Exception:
                fail('could-not-store-session')
        else:
            if os.stat(path).st_mode & 0o077: fail('session-file-permissions')
            ctx=browser.new_context(storage_state=path,accept_downloads=False)
            page=ctx.new_page()
            page.set_default_timeout(7000)
            approve(page,cfg,json.load(sys.stdin))
            print('verified')
        browser.close()

if __name__=='__main__':
    try: main()
    except Exception:
        print('operation-unverified',file=sys.stderr)
        sys.exit(1)
