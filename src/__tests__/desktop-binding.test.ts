import { beforeEach, afterEach, expect, it, vi } from 'vitest';
beforeEach(()=>{vi.resetModules(); const w=new EventTarget() as EventTarget & {fetch:typeof fetch;location:{href:string}};w.fetch=vi.fn();w.location={href:'http://tauri.localhost/'};vi.stubGlobal('window',w);vi.stubGlobal('CustomEvent',class extends Event {detail:unknown;constructor(name:string,options:any){super(name);this.detail=options.detail;}});});
afterEach(()=>vi.unstubAllGlobals());
const value={core_url:'http://127.0.0.1:5347',cloud_url:'http://127.0.0.1:8347',core_pid:123,instance:'a'.repeat(32),release:'fixture-only'};
it('uses runtime endpoints and retains existing session headers',async()=>{
 const raw=vi.mocked(window.fetch);raw.mockResolvedValueOnce(new Response(JSON.stringify({service:'niblit',core_bound:true,process_id:123,desktop_instance:value.instance}))).mockResolvedValueOnce(new Response('{"reply":"fixture"}'));
 const m=await import('../runtimeBinding');m.installDesktopBinding(value);
 await window.fetch(value.core_url+'/chat',{method:'POST',headers:{'X-Niblit-Research-Session':'fixture-session'},body:'{}'});
 expect(raw.mock.calls[0][0]).toBe(value.core_url+'/health');const init=raw.mock.calls[1][1]!;expect(new Headers(init.headers).get('X-Niblit-Desktop-Instance')).toBe(value.instance);expect(new Headers(init.headers).get('X-Niblit-Research-Session')).toBe('fixture-session');
});
it.each(['wrong_pid','wrong_instance','unbound'])('refuses another Core: %s',async(kind)=>{
 const raw=vi.mocked(window.fetch);raw.mockResolvedValue(new Response(JSON.stringify({service:'niblit',core_bound:kind!=='unbound',process_id:kind==='wrong_pid'?456:123,desktop_instance:kind==='wrong_instance'?'b'.repeat(32):value.instance})));
 const m=await import('../runtimeBinding');m.installDesktopBinding(value);await expect(window.fetch(value.core_url+'/chat')).rejects.toThrow('identity mismatch');expect(raw).toHaveBeenCalledTimes(1);
});
it('recovers after temporary unavailability without changing the approved binding',async()=>{
 const raw=vi.mocked(window.fetch);raw.mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(new Response(JSON.stringify({service:'niblit',core_bound:true,process_id:123,desktop_instance:value.instance}))).mockResolvedValueOnce(new Response('{}'));
 const m=await import('../runtimeBinding');m.installDesktopBinding(value);await expect(window.fetch(value.core_url+'/api/status')).rejects.toThrow('offline');expect((await window.fetch(value.core_url+'/api/status')).ok).toBe(true);expect(m.desktopBinding()?.core_url).toBe(value.core_url);
});
it('rejects nonlocal endpoints and incomplete identity',async()=>{const m=await import('../runtimeBinding');expect(()=>m.installDesktopBinding({...value,core_url:'http://example.com'})).toThrow();expect(()=>m.installDesktopBinding({...value,instance:''})).toThrow();});
const bridge=(json:string|undefined)=>{ (window as Window & {NiblitAndroid?:{desktopBindingJson?:()=>string}}).NiblitAndroid={desktopBindingJson:()=>json??''}; };
it.runIf(Boolean(process.env.NIBLIT_LIVE_BINDING))('accepts the live binding an owning Core reports',async()=>{const live=JSON.parse(process.env.NIBLIT_LIVE_BINDING as string);const m=await import('../runtimeBinding');m.installDesktopBinding(live);expect(m.desktopBinding()?.core_pid).toBe(live.core_pid);expect(m.desktopBinding()?.instance).toBe(live.instance);expect(m.desktopBinding()?.core_url).toBe(live.core_url);});
it('installs the binding supplied by the Android mirror WebView',async()=>{bridge(JSON.stringify(value));const m=await import('../runtimeBinding');await m.initializeDesktopBinding();expect(m.desktopBinding()?.core_url).toBe(value.core_url);expect(m.desktopBinding()?.core_pid).toBe(value.core_pid);});
it('leaves the honest unbound state without a bridge or with an empty one',async()=>{bridge('');const m=await import('../runtimeBinding');await m.initializeDesktopBinding();expect(m.desktopBinding()).toBeUndefined();});
it('fails closed on a malformed or unapproved Android binding',async()=>{bridge('{not json');const m=await import('../runtimeBinding');await expect(m.initializeDesktopBinding()).rejects.toThrow('not valid JSON');expect(m.desktopBinding()).toBeUndefined();bridge(JSON.stringify({...value,core_url:'http://example.com'}));expect(()=>m.installDesktopBinding(JSON.parse(JSON.stringify({...value,core_url:'http://example.com'})))).toThrow();bridge(JSON.stringify({...value,core_pid:0}));expect(()=>m.installDesktopBinding(JSON.parse(JSON.stringify({...value,core_pid:0})))).toThrow();bridge(JSON.stringify({...value,instance:''}));expect(()=>m.installDesktopBinding(JSON.parse(JSON.stringify({...value,instance:''})))).toThrow();});
it('routes the Android mirror through the operator-approved remote transport',async()=>{
 const raw=vi.mocked(window.fetch);raw.mockResolvedValueOnce(new Response(JSON.stringify({service:'niblit',core_bound:true,process_id:123,desktop_instance:value.instance}))).mockResolvedValueOnce(new Response('{}'));
 bridge(JSON.stringify({...value,core_url:'https://niblit.example.ts.net',cloud_url:undefined}));
 const m=await import('../runtimeBinding');await m.initializeDesktopBinding();
 expect(m.desktopBinding()?.core_url).toBe('https://niblit.example.ts.net');
 expect(m.desktopBinding()?.cloud_url).toBeUndefined();
 const api=await import('../config/api');
 expect(api.getApiBaseUrl()).toBe('https://niblit.example.ts.net');
 expect(api.getCloudBaseUrl()).toBe('');
 expect(api.CLOUD_BASE_URL_CONFIGURED).toBe(false);
 await window.fetch('https://niblit.example.ts.net/api/status');
 expect(raw.mock.calls[0][0]).toBe('https://niblit.example.ts.net/health');
});
it('refuses a remote mirror transport that is not https or is not a plain origin',async()=>{
 const m=await import('../runtimeBinding');
 for(const bad of ['http://niblit.example.ts.net:8801','https://user:pw@niblit.example.ts.net','https://niblit.example.ts.net/core']){
  bridge(JSON.stringify({...value,core_url:bad}));
  await expect(m.initializeDesktopBinding()).rejects.toThrow('Invalid runtime binding');
  expect(m.desktopBinding()).toBeUndefined();
 }
});
