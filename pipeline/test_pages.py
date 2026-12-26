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


def press(el):
    # On GitHub's machines the simulator holds a touch down until the next command, on any button, so on the
    # phone buttons are pressed from inside the page. Real finger taps are therefore not covered.
    js("arguments[0].click()", el) if kind == "iphone" else el.click()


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


def named(what):
    """Every chart, field and button can be read out, headings don't skip a level, and nothing inside a picture takes the keyboard."""
    bad = js("""const seen = e => e.getClientRects().length, out = [];
      for (const e of document.querySelectorAll('[role=img], [role=radiogroup]')) if (seen(e) && !e.closest('[aria-hidden=true]') && !(e.getAttribute('aria-label') || '').trim()) out.push('no words: ' + (e.className.baseVal ?? e.className));
      for (const e of document.querySelectorAll('input, textarea')) if (seen(e) && !e.labels.length && !e.getAttribute('aria-label')) out.push('no label: ' + e.name);
      for (const e of document.querySelectorAll('[role=img] [tabindex]')) out.push('focus inside a picture');
      let last = 0; for (const h of document.querySelectorAll('h1,h2,h3,h4')) { if (!seen(h)) continue; const n = +h.tagName[1]; if (n > last + 1) out.push('heading jumps to ' + h.tagName + ' ' + h.textContent.slice(0, 20)); last = n; }
      if (!document.querySelector('.skip')) out.push('no skip link');
      return [...new Set(out)].slice(0, 8)""")
    check(not bad, f"{what}: can be used without seeing it {bad or ''}")


def fits(page):
    # nothing wider than the screen, no text cut off or lying over other text
    w = js("return [document.documentElement.scrollWidth, document.documentElement.clientWidth]")
    check(w[0] <= w[1], f"{page}: fits the screen ({w[0]} of {w[1]} px)")
    bad = js("""const out = [], W = document.documentElement.clientWidth;
        const el = [...document.querySelectorAll('main h1, main h2, main h3, main p, main li, main .legend, main .zoom, main .regions, main .tile, main .gcard, main .sign, main .tripbar, main .ticket, main .rt, main .lrow, main .go-bar .primary, main .tl-bar, main summary, main label, .masthead a')].filter(e => e.offsetParent && e.getClientRects().length && (e.matches('summary') || !e.closest('details:not([open])')));
        const box = el.map(e => e.getBoundingClientRect());
        el.forEach((e, i) => { const r = box[i];
          if ((r.right > W + 1 || r.left < -1) && !e.closest('.regions')) out.push('off screen: ' + e.textContent.trim().slice(0, 30));
          for (let j = i + 1; j < el.length; j++) { const q = box[j], f = el[j];
            if (e.contains(f) || f.contains(e) || e.classList.contains('regions') || f.classList.contains('regions') || e.closest('.go-bar, .tripbar') || f.closest('.go-bar, .tripbar')) continue;
            const x = Math.min(r.right, q.right) - Math.max(r.left, q.left), y = Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top);
            if (x > 3 && y > 3 && !(e.matches('.legend') && f.matches('.zoom')) && !(f.matches('.legend') && e.matches('.zoom')))
              out.push(`overlap ${Math.round(x)}x${Math.round(y)}: ` + e.textContent.trim().slice(0, 25) + ' / ' + f.textContent.trim().slice(0, 25)); } });
        const z = document.querySelector('.zoom'); if (z) for (const s of document.querySelectorAll('.legend > span')) { const a = z.getBoundingClientRect(), b = s.getBoundingClientRect();
          if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) out.push('zoom covers legend'); }
        return out.slice(0, 6);""")
    check(not bad, f"{page}: nothing overlaps or runs off the screen {bad or ''}")


print(kind, js("return navigator.userAgent"), js("return [innerWidth, innerHeight, devicePixelRatio]"))

# ---- airports page: a region filters the map, tiles, lists and charts
d.get(base + "/airports.html")
wait("document.querySelector('.board')", "airports: lists drawn")
wait("document.querySelectorAll('.dots circle').length > 300", "airports: map drawn")
check(js("return getComputedStyle(document.querySelector('.map .dots circle')).transitionDuration.split(',').every(t => parseFloat(t) === 0)"), "map dots are the right size at once, not shrinking into place")
seen = {}
for r in ("na", "eu", "as", "me", "oc", "la", "world"):
    b = d.find_element(By.CSS_SELECTOR, f".regions [data-r={r}]")
    js("arguments[0].scrollIntoView({block:'nearest',inline:'center'})", b)
    time.sleep(0.3)
    press(b)
    time.sleep(0.9)
    check(b.get_attribute("aria-pressed") == "true", f"{r}: button is on")
    seen[r] = js("return ['#boards','#nat','#boards-h'].map(q => document.querySelector(q).innerText).join('|')")
    # every airport linked below the map is one of the dots still lit on it
    stray = js("""const lit = new Set([...document.querySelectorAll('.dots circle:not(.off) title')].map(t => t.textContent.slice(0, 3)));
        return [...new Set([...document.querySelectorAll('#boards a, #nat a')].map(a => a.href.slice(-3)))].filter(c => !lit.has(c))""")
    check(not stray, f"{r}: tiles, lists and charts match the map {stray or ''}")
    fits(r)
    shot(f"airports_{r}")
more = d.find_element(By.CSS_SELECTOR, ".more-btn")
press(more)
check("Spirit" not in js("return document.querySelector('#nat').innerText"), "airlines that stopped flying aren't ranked")
if js("return innerWidth <= 620"):
    few = js("return [...document.querySelectorAll('.board')].filter(b => b.offsetParent).length")
    press(d.find_element(By.CSS_SELECTOR, "#all-boards"))
    check(few == 4 and js("return [...document.querySelectorAll('.board')].every(b => b.offsetParent)"), "a phone shows four lists, then all of them")
check(js("return document.querySelectorAll('.board')[0].querySelectorAll('li.more')[4].offsetParent !== null"), "Show 10 opens the list")
vb = js("return document.querySelector('#map svg').getAttribute('viewBox')")
press(d.find_element(By.CSS_SELECTOR, ".zoom [data-z='1.6']"))
time.sleep(0.8)
check(js("return document.querySelector('#map svg').getAttribute('viewBox')") != vb, "zoom works")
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

# ---- check a connection: form -> tickets -> result -> back
d.get(base + "/index.html")
wait("document.querySelector('#example')", "index: form drawn")
wait("document.querySelector('#hero-map .labels text')", "index: map drawn")
time.sleep(1)
fits("index form")
named("index form")
shot("index_form")
check(js("return [...document.querySelectorAll('.leg-route')].every(e => !e.offsetParent)"), "an empty card asks only for the flight number and date")
js("document.querySelector('#go').click()")
time.sleep(1.2)
near = js("const e = document.querySelector('#form-error').getBoundingClientRect(), f = document.activeElement.getBoundingClientRect(); return [document.activeElement.name, Math.round(e.top - f.bottom), f.top >= 0 && e.bottom <= innerHeight]")
check(near[0] == "start" and 0 <= near[1] < 40 and near[2], f"an error sits by its field, on screen {near}")
fits("index form with an error")
# UA 2331 flies several routes: the date must show even while it asks which one
ahead = time.strftime("%Y-%m-%d", time.localtime(time.time() + 20 * 86400))
js("""const set = (e, v, t) => { e.value = v; e.dispatchEvent(new Event(t, {bubbles: true})); };
  set(document.querySelector('[name=code]'), 'UA 2331', 'input'); set(document.querySelector('[name=date]'), arguments[0], 'change')""", ahead)
wait("document.querySelector('.leg .pick, .leg.is-ticket')", "a flight number is looked up")
check(js("return document.querySelector('.f-date').classList.contains('has-value') && document.querySelectorAll('.f-date')[1].classList.contains('has-value')"), "the chosen date shows in both cards")
check(js("return !document.querySelector('.leg').classList.contains('is-short') && document.querySelectorAll('.leg')[1].classList.contains('is-short')"), "route and times appear for that card only")
js("sessionStorage.clear(); document.querySelector('#clear').click()")
d.get("about:blank")
js("return 1")
d.get(base + "/index.html")
wait("document.querySelector('#hero-map .labels text')", "index: opened again")
time.sleep(1)
# the first visit's offer: a labelled example, then a blank form, and never again
check(js("return document.querySelector('#new-here').offsetParent !== null"), "a first visit offers an example")
wait("!document.querySelector('#hero-odds').hidden", "the example's odds are on the map")
tag = js("return document.querySelector('#hero-odds b').textContent")
check(js("""const t = document.querySelector('#hero-odds').getBoundingClientRect(), l = document.querySelector('.hero .lede').getBoundingClientRect(),
  b = document.querySelector('#start-here').getBoundingClientRect(), hit = (a, c) => a.left < c.right && c.left < a.right && a.top < c.bottom && c.top < a.bottom;
  return t.left >= 0 && t.right <= innerWidth && !hit(t, l) && !hit(t, b) && b.bottom <= innerHeight"""), "the odds clear the text, and the main button is on the first screen")
press(d.find_element(By.CSS_SELECTOR, "#start-here"))
time.sleep(1.2)
check(js("const y = document.querySelector('#it-h').getBoundingClientRect().top; return document.activeElement.name === 'start' && y >= 0 && y < innerHeight / 2"), "Check my layover goes to the first box")
js("document.activeElement.blur(); scrollTo({top: 0, behavior: 'instant'})")
time.sleep(0.4)
press(d.find_element(By.CSS_SELECTOR, "#tour"))
wait("document.querySelectorAll('.guide').length === 3 && document.body.dataset.view === 'result'", "the example opens with three labels")
time.sleep(2.2)
check(js("return document.querySelector('.pct').dataset.v") + "%" == tag, f"the example gives the odds shown on the map ({tag})")
fits("first-visit example")
shot("first_visit")
js("document.querySelector('#try-yours').scrollIntoView({block: 'center'})")
time.sleep(0.5)
shot("first_visit_end")
press(d.find_element(By.CSS_SELECTOR, "#try-yours"))
time.sleep(1)
check(js("return document.body.dataset.view === 'form' && [...document.querySelectorAll('.leg [name=code], [name=start]')].every(e => !e.value) && document.querySelectorAll('.leg').length === 2"), "Now try yours opens an empty form")
d.get(base + "/index.html")
wait("document.querySelector('#hero-map .labels text')", "index: second visit")
check(js("return document.querySelector('#new-here').offsetParent === null"), "a second visit doesn't offer it")
js("document.querySelector('#example').click()")
wait("document.querySelectorAll('.leg.is-ticket').length === 2", "the example's flights fold into tickets")
fits("index tickets")
shot("index_tickets")
press(d.find_element(By.CSS_SELECTOR, ".ticket"))
time.sleep(0.4)
check(js("return document.querySelector('.leg-edit').offsetParent !== null && !document.querySelector('.leg').classList.contains('is-ticket')"), "tapping a ticket opens its fields")
one_line = js("const a = document.querySelector('.f-code input').getBoundingClientRect(), b = document.querySelector('.f-date input').getBoundingClientRect(); return Math.abs(a.top - b.top) < 6 && b.left >= a.right - 1")
check(one_line, "flight number and date share a line")
fits("index editing a ticket")
ask = js("const s = document.querySelector('.seg-ask'); return [!!s.offsetParent, s.querySelectorAll('input').length, s.querySelector('input:checked').value]")
check(ask == [True, 2, "one"], f"one ticket or separate is asked in the open {ask}")
if kind == "iphone":
    js("scrollTo(0, 0)")
    time.sleep(0.4)
    b = js("const r = document.querySelector('#go').getBoundingClientRect(); return [r.top, r.bottom, visualViewport.height]")
    check(b[0] > 0 and b[1] <= b[2] + 1, f"the Check button is pinned on screen {b}")
press(d.find_element(By.CSS_SELECTOR, "#go"))
wait("document.querySelector('.conn .hubg')", "index: example gives a result with the hub's grades")
time.sleep(2.2)
check(js("return document.body.dataset.view === 'result' && document.querySelector('.itinerary').offsetParent === null"), "the form folds away")
check(js("const p = document.querySelector('.pct'); return p.textContent === p.dataset.v + '%'"), "the number settles on the right value")
r = js("return document.querySelector('.sign').getBoundingClientRect().top + scrollY")
check(r < js("return innerHeight"), f"the answer is on the first screen (at {r:.0f} px)")
bar = js("""const b = document.querySelector('.tl-bar').getBoundingClientRect().width, parts = [...document.querySelectorAll('.tl-bar')][0].querySelectorAll('i');
    const mins = [...parts].map(p => parseFloat(p.style.flexGrow)), w = [...parts].map(p => p.getBoundingClientRect().width), tot = mins.reduce((a, c) => a + c, 0);
    return Math.max(...mins.map((m, i) => Math.abs(w[i] / b - m / tot)))""")
check(bar < 0.02, f"the layover bar is to scale (off by {bar:.3f})")
check(js("return !!document.querySelector('.record-line b')"), "the result shows how such odds have turned out")
lad = js("""const n = (e) => parseFloat(e.textContent), w = [...document.querySelectorAll('.why li b')].map(n), p = +document.querySelector('.pct').dataset.v,
    want = (1 - w[0] / 100) * (1 - w[1] / 100) * 100, i = [...document.querySelectorAll('.ld-bar i')], tot = i.reduce((a, e) => a + +e.style.flexGrow, 0);
    return [p, Math.round(want), Math.abs(tot - 1) < .002, [...document.querySelectorAll('.ladder li')].map(e => e.innerText.replace(/\\n/g, ' '))]""")
check(abs(lad[0] - lad[1]) <= 1 and lad[2] and any("Overnight" in x and "%" in x for x in lad[3]), f"the arrival odds add up, with what happens otherwise {lad}")
check(js("return !document.querySelector('.guide')"), "no labels on an ordinary result")
fits("index result")
shot("index_result")
js("document.querySelector('.more-detail summary').click()")
time.sleep(0.8)
check(js("return document.querySelectorAll('.more-detail .chart svg').length") == 1, "More detail opens with its chart")
fits("index more detail")
shot("index_more")
card = d.execute_async_script("""const done = arguments[0]; import('./js/share.js').then(async m => {
    const e = await import('./js/engine.js'), g = new e.Engine(); await g.load('.'); const w = await (await fetch('data/world.json')).json();
    const R = [{origin: 'SEA', dest: 'LHR', date: '2027-01-12', carrier: 'BA', number: '48'}, {origin: 'LHR', dest: 'SIN', date: '2027-01-13', carrier: 'BA', number: '15'}];
    const c = await m.drawCard({R, results: [{I: R[0], O: R[1], r: {pMiss: .058, pCx: .02, L: 90, tMedian: 60}, out: {planned: .92, overnight: [.04, .08], later: .04}}]}, g, w); done([c.width, c.height, c.toDataURL('image/png').length]); }).catch(x => done(String(x)))""")
check(isinstance(card, list) and card[0] == 1080 and card[2] > 50000, f"the share card draws {card}")
# later flights carry their own odds, and tapping one checks it
n = js("return document.querySelectorAll('button.lrow').length")
check(n >= 1, f"later flights are listed with odds ({n})")
miss = "document.querySelector('.why li b').textContent"
want = js("const b = document.querySelector('button.lrow'); return [b.dataset.n, b.querySelector('.lp').textContent]")
press(d.find_element(By.CSS_SELECTOR, "button.lrow"))
time.sleep(2.5)
got = js("return [document.querySelectorAll('[name=code]')[1].value.split(' ')[1], " + miss + "]")
check(got == want, f"tapping one gives the same flight and odds {want} {got}")
press(d.find_element(By.CSS_SELECTOR, ".swap-back"))
time.sleep(2.5)
check(js("return !document.querySelector('.swap-back')"), "and back to the first flight")
check(js("return document.activeElement.matches('#results h2')"), "the keyboard carries on from the result")
check(js("return / in \\d+ people/.test(document.querySelector('.why').textContent)"), "the odds are in plain words too")
# sharing
press(d.find_element(By.CSS_SELECTOR, "#share"))
time.sleep(0.4)
check(js("const r = document.querySelector('#share-menu').getBoundingClientRect(); return r.width > 200 && r.left >= 0 && r.right <= innerWidth"), "Share offers a link or a picture")
shot("share_menu")
press(d.find_element(By.CSS_SELECTOR, "#share"))
# leaving and coming back keeps the trip
v = js("return document.querySelector('.pct').dataset.v")
d.get(base + "/airport.html?code=ORD")
wait("document.querySelectorAll('.jump button').length >= 5", "ORD: jump bar drawn")
js("[...document.querySelectorAll('.jump button')].find(b => b.textContent === 'Trend').click()")
time.sleep(1.6)
gap = js("return document.querySelector('[data-jump=Trend]').getBoundingClientRect().top - document.querySelector('.jump').getBoundingClientRect().bottom")
check(0 <= gap < 40 and js("return document.querySelector('.jump [aria-current=true]').textContent") == "Trend", f"the jump bar lands on its section ({gap:.0f} px below the bar)")
shot("airport_jump")
d.back()
wait("document.querySelector('.pct') && document.body.dataset.view === 'result'", "Back from an airport returns to the result")
time.sleep(1)
check(js("return document.querySelector('.pct').dataset.v") == v, "with the same odds")
d.refresh()
wait("document.querySelector('.pct') && document.body.dataset.view === 'result'", "a reload keeps the result")
time.sleep(1)
press(d.find_element(By.CSS_SELECTOR, "#edit"))
time.sleep(1)
check(js("return document.body.dataset.view === 'form' && document.querySelectorAll('.leg').length === 2"), "Edit brings the flights back")
check(js("return document.querySelector('link[rel=apple-touch-icon]') && document.querySelector('link[rel=manifest]') ? true : false"), "home-screen icon is linked")
press(d.find_element(By.CSS_SELECTOR, "#clear"))
time.sleep(0.5)
check(js("return [...document.querySelectorAll('.leg [name=code], [name=start]')].every(e => !e.value) && document.querySelector('#example').offsetParent !== null"), "Start over empties the form")
# a link opens the trip, and it's then a recent trip; the date is always ahead
day = time.strftime("%Y%m%d", time.localtime(time.time() + 20 * 86400))
d.get("about:blank")
d.get(f"{base}/index.html#trip=SEA_UA2835.{day}.ORD.1042.1700_UA2331.{day}.BOS.1824.2159")
wait("document.querySelector('.pct') && document.body.dataset.view === 'result'", "a link opens straight to the result")
time.sleep(1.5)
press(d.find_element(By.CSS_SELECTOR, "#edit"))
time.sleep(0.8)
press(d.find_element(By.CSS_SELECTOR, "#clear"))
time.sleep(0.8)
check(js("return document.querySelectorAll('.rt').length") == 1, "the trip is listed under Recent trips")
fits("index recent trips")
shot("index_recent")
press(d.find_element(By.CSS_SELECTOR, ".rt"))
wait("location.hash === '#result' && document.body.dataset.view === 'result'", "one tap checks it again")
named("result")
# a trip with two connections says things once, and leaves out later flights that would miss the next one
day2 = time.strftime("%Y%m%d", time.localtime(time.time() + 21 * 86400))
d.get("about:blank")
d.get(f"{base}/index.html#trip=SEA_BA48.{day}.LHR.1905.1250.----e_BA1.{day2}.JFK.1420.1720_B6123.{day2}.MCO.2100.2359")
wait("document.querySelectorAll('.conn').length === 2", "a trip with two connections opens")
time.sleep(1.5)
check(js("return document.querySelectorAll('.ladder')[0].innerText.includes('Later, maybe') && !document.querySelectorAll('.ladder')[0].innerText.includes('Overnight')"), "abroad, where our flight list is partial, nothing is claimed about the night")
check(js("return document.querySelectorAll('.drivers + .caption').length") == 1 and js("return document.querySelectorAll('.alert').length && !/too late/.test(document.querySelector('#results').innerText)"), "notes are said once, and no later flight is too late")
fits("index two connections")
named("two connections")
shot("two_connections")
d.get("about:blank")
d.get(f"{base}/index.html#trip=SEA_UA2835.{day}.ORD.1042.1700.---s-_UA2331.{day}.BOS.1824.2159")
wait("document.querySelector('.ladder')", "a trip on separate tickets opens")
time.sleep(1.2)
check(js("return /buy a new ticket/.test(document.querySelector('.ladder').innerText) && !/Overnight|free seats/.test(document.querySelector('.conn-main').innerText)"), "separate tickets: a miss means a new ticket")
fits("index separate tickets")
shot("separate")
nav = js("return [...document.querySelectorAll('.nav nav a')].map(a => [a.innerText.trim(), a.getBoundingClientRect().right <= innerWidth])")
check(len(nav) == 3 and all(t and ok for t, ok in nav), f"the menu has words {[t for t, _ in nav]}")
d.get(base + "/record.html")
wait("document.querySelectorAll('.rec-rows li').length >= 5", "track record: chart drawn")
fits("track record")
named("track record")
shot("record")
d.get(base + "/how.html")
wait("document.querySelectorAll('main .ic').length >= 12", "how it works: drawn")
fits("how it works")
named("how it works")
shot("how")
pic = d.execute_async_script("""const done = arguments[0], m = document.querySelector('meta[property="og:image"]').content, i = new Image();
    i.onload = () => done([i.naturalWidth, i.naturalHeight]); i.onerror = () => done(null); i.src = 'icons/' + m.split('/').pop();""")
check(pic == [1200, 630], f"the picture for a sent link is there {pic}")
d.get(base + "/index.html")
wait("document.querySelector('#example')", "index: back on the form")
small = js("""return [...document.querySelectorAll('input, select, textarea')].filter(e => e.offsetParent && parseFloat(getComputedStyle(e).fontSize) < 16).map(e => e.name || e.id)""")
check(not small or kind != "iphone", f"no field makes the iPhone zoom in when tapped {small or ''}")
d.quit()
print("\nall page checks passed" if not fails else f"\n{len(fails)} failed: {fails}")
sys.exit(bool(fails))
