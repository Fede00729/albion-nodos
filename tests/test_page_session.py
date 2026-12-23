"""The page must not reload itself on Supabase session events. Needs Node >= 18."""
import json
import shutil
import subprocess

import pytest

from conftest import ROOT

pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="Node is not installed")


def reloads(*events):
    """How many times the page would reload with that sequence of (event, email or None)."""
    code = f"""
      import {{ onPersonChange }} from {json.dumps((ROOT / "web" / "backend.js").as_uri())};
      let n = 0;
      const notify = onPersonChange(() => n++);
      for (const [ev, mail] of {json.dumps(events)}) notify(ev, mail && {{ user: {{ email: mail }} }});
      console.log(n);"""
    r = subprocess.run(["node", "--input-type=module", "-e", code], capture_output=True, text=True, check=True)
    return int(r.stdout)


def test_loading_the_page_does_not_reload_it():
    assert reloads(("INITIAL_SESSION", None)) == 0
    assert reloads(("INITIAL_SESSION", "a@x.com")) == 0
    # coming back from Google, the order of the two events may vary
    assert reloads(("SIGNED_IN", "a@x.com"), ("INITIAL_SESSION", "a@x.com")) == 0


def test_returning_to_the_tab_or_refreshing_the_token_does_not_reload():
    assert reloads(("INITIAL_SESSION", "a@x.com"), ("SIGNED_IN", "A@x.com"), ("TOKEN_REFRESHED", "a@x.com")) == 0


def test_signing_in_out_or_switching_accounts_reloads():
    assert reloads(("INITIAL_SESSION", None), ("SIGNED_IN", "a@x.com")) == 1
    assert reloads(("INITIAL_SESSION", "a@x.com"), ("SIGNED_OUT", None)) == 1
    assert reloads(("INITIAL_SESSION", "a@x.com"), ("SIGNED_IN", "b@x.com")) == 1
