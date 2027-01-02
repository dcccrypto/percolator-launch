// wk <url> <seconds> : opens the page in a fresh store of the system's WebKit (Safari's engine), prints one JSON line: bars = ms until TradingView's series has bars; lib = the library's large files as each frame asked for them
import WebKit
class D: NSObject, WKNavigationDelegate {
 func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { print("{\"error\":\"\(e.localizedDescription)\"}"); exit(1) }
 func webView(_ w: WKWebView, didReceive c: URLAuthenticationChallenge, completionHandler h: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) { if let t = c.protectionSpace.serverTrust, c.protectionSpace.host == "localhost" { h(.useCredential, URLCredential(trust: t)) } else { h(.performDefaultHandling, nil) } } }
setbuf(stdout, nil)
let app = NSApplication.shared; app.setActivationPolicy(.accessory); let d = D(), id = UUID(), cfg = WKWebViewConfiguration(); cfg.websiteDataStore = WKWebsiteDataStore(forIdentifier: id)
// no screen, no frames: a clock of 16 ms in their place, for both versions alike
let frames = "window.__e=[];addEventListener('error',(e)=>window.__e.push(String(e.message||e.target?.src).slice(0,120)),true);addEventListener('unhandledrejection',(e)=>window.__e.push('rej '+String(e.reason).slice(0,120)));window.requestAnimationFrame=(f)=>setTimeout(()=>f(performance.now()),16);window.cancelAnimationFrame=(n)=>clearTimeout(n);window.IntersectionObserver=class{constructor(f){this.f=f}observe(t){setTimeout(()=>{const r=t.getBoundingClientRect();if(r.width)this.f([{isIntersecting:true,intersectionRatio:1,target:t,boundingClientRect:r,intersectionRect:r,rootBounds:null,time:performance.now()}],this)},50)}unobserve(){}disconnect(){}takeRecords(){return[]}};"
cfg.userContentController.addUserScript(WKUserScript(source: frames, injectionTime: .atDocumentStart, forMainFrameOnly: false))
let w = WKWebView(frame: NSRect(x: 0, y: 0, width: 390, height: 844), configuration: cfg); w.navigationDelegate = d
w.customUserAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1"
typealias SetB = @convention(c) (NSObject, Selector, Bool) -> Void
let sel = NSSelectorFromString("_setWindowOcclusionDetectionEnabled:"); if w.responds(to: sel) { unsafeBitCast(w.method(for: sel), to: SetB.self)(w, sel, false) } else { print("no occlusion switch") }
let win = NSWindow(contentRect: NSRect(x: 20, y: 20, width: 390, height: 844), styleMask: [.borderless], backing: .buffered, defer: false); win.contentView = w; win.alphaValue = 0.01; win.orderFrontRegardless()
let t0 = Date(), limit = Double(CommandLine.arguments[2])!; w.load(URLRequest(url: URL(string: CommandLine.arguments[1])!))
let js = """
(() => { const q = (s) => !!document.querySelector(s), t = Math.round(performance.now()); window.__t ??= {}; const m = document.querySelector('main')?.innerText ?? '';
 if (/[$][0-9]/.test(m)) __t.price ??= t; if (q('[data-early-bars][data-painted]')) __t.first ??= t;
 const all = performance.getEntriesByType('resource');
 const rows = all.filter((e) => /snapshot|index-stats/.test(e.name)).map((e) => e.name.replace(/^.*[/]api[/]/, '').slice(0, 24) + ' ' + e.initiatorType + ' ' + Math.round(e.startTime) + '>' + Math.round(e.responseStart) + '-' + Math.round(e.responseEnd));
 return JSON.stringify({ bars: __t.price !== undefined && __t.first !== undefined, ...__t, fcp: Math.round(performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? -1), rows, t, n: all.length }); })()
"""
func look() { w.evaluateJavaScript(js) { r, _ in let s = Date().timeIntervalSince(t0), txt = (r as? String) ?? "{}"
 if txt.contains("\"bars\":true") || s > limit { print(txt); w.removeFromSuperview(); WKWebsiteDataStore.remove(forIdentifier: id) { _ in exit(0) }; DispatchQueue.main.asyncAfter(deadline: .now() + 2) { exit(0) }; return }
 DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { look() } } }
look(); app.run()
