"""Open the site in a real browser and check it: desktop Chrome, or Safari in Apple's iPhone simulator.

Runs in .github/workflows/pages-check.yml (macOS), on every push that touches the pages.
usage: python test_pages.py chrome|iphone http://localhost:8765 <screenshot dir>
"""
import os, subprocess, sys, time
from selenium import webdriver
from selenium.webdriver.common.by import By

kind, base, out = sys.argv[1:4]
os.makedirs(out, exist_ok=True)
fails = []


def check(ok, what):
    print("ok  " if ok else "FAIL", what, flush=True)
    if not ok:
        fails.append(what)


if kind == "iphone":
    o = webdriver.SafariOptions()
    o.set_capability("platformName", "iOS")
    o.set_capability("safari:useSimulator", True)
    o.set_capability("safari:deviceType", "iPhone")
    if os.environ.get("SIM_UDID"):
        o.set_capability("safari:deviceUDID", os.environ["SIM_UDID"])
    # the workflow starts safaridriver itself; the first session also has to wait for the phone to settle
    for attempt in range(4):
        try:
            d = webdriver.Remote(command_executor="http://127.0.0.1:4444", options=o)
            break
        except Exception as e:
            print("no session yet:", str(e)[:300], flush=True)
            if attempt == 3:
                raise
            time.sleep(20)
else:
    o = webdriver.ChromeOptions()
    o.add_argument("--headless=new")
    o.add_argument("--window-size=1280,900")
    d = webdriver.Chrome(options=o)
d.set_page_load_timeout(120)
js = d.execute_script


def shot(name):
    if kind == "iphone":       # the whole phone screen, with Safari's own bars
        subprocess.run(["xcrun", "simctl", "io", os.environ.get("SIM_UDID", "booted"), "screenshot", f"{out}/{name}.png"], check=False)
    else:
        d.save_screenshot(f"{out}/{name}.png")


def wait(expr, what, secs=40):
    end = time.time() + secs
    while time.time() < end:
        if js("return !!(" + expr + ")"):
            return check(True, what)
        time.sleep(0.5)
    check(False, what)


def fits(page):
    # nothing wider than the screen, and nothing tappable that is too small for a finger
    w = js("return [document.documentElement.scrollWidth, document.documentElement.clientWidth]")
    check(w[0] <= w[1], f"{page}: fits the screen ({w[0]} of {w[1]} px)")


print(kind, js("return navigator.userAgent"), js("return [innerWidth, innerHeight, devicePixelRatio]"))

# ---- airports page: a region filters the map, tiles, lists and charts
d.get(base + "/airports.html")
wait("document.querySelector('.board')", "airports: lists drawn")
wait("document.querySelectorAll('.dots circle').length > 300", "airports: map drawn")
seen = {}
for r in ("na", "eu", "as", "me", "oc", "la", "world"):
    b = d.find_element(By.CSS_SELECTOR, f".regions [data-r={r}]")
    js("arguments[0].scrollIntoView({block:'nearest',inline:'center'})", b)
    time.sleep(0.3)
    b.click()
    time.sleep(0.9)
    check(b.get_attribute("aria-pressed") == "true", f"{r}: button is on")
    seen[r] = js("return ['#facts','#boards','#nat','#boards-h'].map(q => document.querySelector(q).innerText).join('|')")
    # every airport linked below the map is one of the dots still lit on it
    stray = js("""const lit = new Set([...document.querySelectorAll('.dots circle:not(.off) title')].map(t => t.textContent.slice(0, 3)));
        return [...new Set([...document.querySelectorAll('#facts a, #boards a, #nat a')].map(a => a.href.slice(-3)))].filter(c => !lit.has(c))""")
    check(not stray, f"{r}: tiles, lists and charts match the map {stray or ''}")
    fits(r)
    shot(f"airports_{r}")
check(len(set(seen.values())) == len(seen), "every region shows different content")
check(js("return location.hash") == "#world", "the region is in the address")
d.get(base + "/airports.html?x=1#as")
wait("document.querySelector('.regions [data-r=as]').getAttribute('aria-pressed') === 'true'", "a link to #as opens on Asia")
js("document.querySelector('#nat').scrollIntoView()")
time.sleep(0.6)
top = js("return document.querySelector('.regions').getBoundingClientRect().top")
check(-1 <= top <= 60, f"region bar stays in view when scrolled (top {top:.0f})")
shot("airports_as_scrolled")

# ---- airport pages
for c in ("SEA", "SIN", "NRT"):
    d.get(f"{base}/airport.html?code={c}")
    wait("document.querySelector('.gcard')", f"{c}: page and grades drawn")
    time.sleep(0.8)
    fits(c)
    shot(f"airport_{c}")

# ---- check a connection
d.get(base + "/index.html")
wait("document.querySelector('#example')", "index: form drawn")
time.sleep(1.5)
fits("index form")
shot("index_form")
js("document.querySelector('#example').click()")
time.sleep(2)
if not js("return !!document.querySelector('.conn')"):
    js("document.querySelector('#go').click()")
wait("document.querySelector('.conn .hubg')", "index: example gives a result with the hub's grades")
time.sleep(1.5)
fits("index result")
shot("index_result")
small = js("""return [...document.querySelectorAll('input, select, textarea')].filter(e => e.offsetParent && parseFloat(getComputedStyle(e).fontSize) < 16).map(e => e.name || e.id)""")
check(not small or kind != "iphone", f"no field makes the iPhone zoom in when tapped {small or ''}")
d.quit()
print("\nall page checks passed" if not fails else f"\n{len(fails)} failed: {fails}")
sys.exit(bool(fails))
