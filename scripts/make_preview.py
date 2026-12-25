"""Draw web/icons/preview.png, the picture shown when the site's link is sent in a message.

It is the site's own first screen, so run this again if that changes a lot. Needs Chrome, selenium and both fonts.
usage: (cd web && python -m http.server 8765 &) ; python scripts/make_preview.py [http://localhost:8765]
"""
import sys, time
from selenium import webdriver

base = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8765"
o = webdriver.ChromeOptions()
for a in ("--headless=new", "--hide-scrollbars", *sys.argv[2:]):
    o.add_argument(a)
d = webdriver.Chrome(options=o)
d.execute_cdp_cmd("Emulation.setDeviceMetricsOverride", {"width": 1200, "height": 630, "deviceScaleFactor": 1, "mobile": False})
d.get(base + "/index.html")
d.execute_script("""const s = document.createElement('style'); s.textContent = `
  .nav nav, .hero-go, .colophon { display: none !important; } .layout { visibility: hidden; height: 0; } .itinerary { width: 35rem; max-width: none; } .nav { padding: 2.2rem 2.6rem 0; } .brand { font-size: 2rem; } .brand-ic { width: 2.2rem; height: 2.2rem; }
  .hero { padding: 3.4rem 2.6rem 0; } .hero h1 { font-size: 6.3rem; } .hero .lede, .first .hero .lede { font-size: 1.75rem; max-width: 25rem; }
  .hero-map { height: 640px !important; min-height: 0; } .hero-odds small { font-size: 1.15rem; } .hero-odds b { font-size: 4.4rem; } body { overflow: hidden; }`;
  document.head.append(s); dispatchEvent(new Event('resize'));""")
time.sleep(4)
d.execute_script("dispatchEvent(new Event('resize'))")
time.sleep(1.5)
d.save_screenshot("web/icons/preview.png")
d.quit()
