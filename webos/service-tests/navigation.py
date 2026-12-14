"""Run against the production build with system Chromium and Python Playwright."""
import http.server
import shutil
import threading
from functools import partial

from playwright.sync_api import sync_playwright, expect

handler = partial(http.server.SimpleHTTPRequestHandler, directory="dist")
with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as pw:
    threading.Thread(target=server.serve_forever, daemon=True).start()
    browser = pw.chromium.launch(executable_path=shutil.which("google-chrome") or shutil.which("chromium"))
    page = browser.new_page(viewport={"width": 1920, "height": 1080})
    requests = []
    page.on("request", lambda r: requests.append(r.url))
    page.on("pageerror", lambda e: print("Page error", e))
    page.goto(f"http://127.0.0.1:{server.server_port}")
    page.get_by_text("Kaynaklar", exact=True).first.click(timeout=5000)
    expect(page.get_by_role("status")).to_contain_text("BRIDGE_UNAVAILABLE")
    assert not any(":8789/" in url or "/hls-" in url for url in requests)
    page.get_by_text("LAN Sync", exact=True).click()
    field = lambda name: page.get_by_role("button", name=name, exact=True)
    field("IP Adresi").focus()
    press = page.keyboard.press
    press("ArrowRight")
    expect(field("Port")).to_be_focused()
    press("ArrowLeft")
    expect(field("IP Adresi")).to_be_focused()
    for name, value, target in [("IP Adresi", "192.168.1.10", "Port"),
                                ("Port", "8787", "6 Haneli PIN"),
                                ("6 Haneli PIN", "012345", "Eşleştir")]:
        press("Enter")
        editor = page.get_by_role("textbox", name=name)
        expect(editor).to_be_focused()
        editor.fill(value)
        press("Enter")
        expect(field(target)).to_be_focused()
        expect(field(name)).to_contain_text(value)
    press("ArrowLeft")
    press("Enter")
    press("Escape")
    expect(field("6 Haneli PIN")).to_be_focused()
    press("ArrowRight")
    expect(field("Eşleştir")).to_be_focused()
    page.close()
    page = browser.new_page(viewport={"width": 1920, "height": 1080})
    page.add_init_script('''window.logCalls=[];window.rects=0;
 const rect=Element.prototype.getBoundingClientRect;
 Element.prototype.getBoundingClientRect=function(){rects++;return rect.call(this)};
 const items=Array.from({length:20},(_,i)=>({id:String(i),title:'Card '+i,sourceId:'sample',type:'MOVIE'}));
 window.PalmServiceBridge=class {call(path,body){
 const m=path.split('/').pop();logCalls.push([m,JSON.parse(body)]);
 const result=({ping:{version:'0.2.23'},getLibrarySnapshot:{sources:[{name:"Sample",id:"sample",enabled:true,supportedTypes:["MOVIE"]}],prefs:{language:'tr',accentTheme:'cyan',hasSeenCategoryOrderHint:true},repos:[],paired:false},getHomeHistory:{progress:[],episodes:[]},getHome:Array.from({length:10},(_,i)=>({title:'List '+i,items})),getBrowsePresets:[{id:'trending',label:'Trending',isDefault:true}],browseMedia:{items}})[m] || [];
 setTimeout(()=>this.onservicecallback(JSON.stringify({returnValue:true,result})),20)
 } cancel(){} }''')

    page.goto(f"http://127.0.0.1:{server.server_port}")
    cards = page.locator(".tv-card")
    expect(cards.first).to_be_visible()
    assert cards.count() < 200
    cards.first.focus()
    reads = page.evaluate('''() => {
        rects = 0;
        window.dispatchEvent(new KeyboardEvent("keydown", {key:"ArrowRight"}));
        return rects;
    }''')
    assert reads < 10
    expect(cards.nth(1)).to_be_focused()
    for row in range(1, 10):
        page.keyboard.press("ArrowDown")
        expect(page.locator(".tv-section:has(.tv-card:focus) h2")).to_have_text(f"List {row}")
    page.get_by_text("Filmler", exact=True).first.click()
    expect(cards.first).to_be_visible()
    assert page.evaluate('logCalls.filter(x=>x[0]==="browseMedia").length') == 1
    page.get_by_text("Ana Sayfa", exact=True).first.click()
    expect(page.get_by_text("List 0", exact=True)).to_be_visible()
    assert page.evaluate('logCalls.filter(x=>x[0]==="getHome").length') == 1
    browser.close()
    server.shutdown()
    print("Production bridge guard, lazy HLS and remote pairing navigation passed")
