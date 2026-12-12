#!/usr/bin/env python3
"""Compatibility entry point; use the worker under src for new integrations."""
from pathlib import Path
from runpy import run_path
import sys

_worker = Path(__file__).resolve().parent / 'src/workers/reports/pack-original.py'
sys.path.insert(0, str(_worker.parent))
if __name__ == '__main__':
    run_path(str(_worker), run_name='__main__')
else:
    globals().update({name: value for name, value in run_path(str(_worker)).items()
                      if not name.startswith('_')})
