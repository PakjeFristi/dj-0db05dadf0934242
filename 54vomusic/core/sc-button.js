// The "Send to 54VoMusic" bookmark button for SoundCloud pages, and the app side that reads what it sends.
// The button only reads the page you are looking at (title, description, loaded comments). It downloads no audio.
import { tracksFromText, idComments, djFromTitle } from './setinfo.js';
import { uid } from './store.js';

export function bookmarkletCode(appUrl) {
  const js = `(function(){
var go=function(){try{
var h=(window.__sc_hydration||[]).find(function(x){return x.hydratable==='sound'});var s=h&&h.data||{};
var q=function(sel){return document.querySelector(sel)};
var title=s.title||(q('meta[property="og:title"]')||{}).content||document.title;
var user=(s.user&&s.user.username)||'';
var desc=s.description||((q('.truncatedAudioInfo__content,.sc-type-small.truncatedUserDescription')||{}).innerText)||'';
var cs=[].slice.call(document.querySelectorAll('.commentItem')).slice(0,400).map(function(e){var g=function(c){var x=e.querySelector('.commentItem__'+c);return x?x.innerText.trim():''};return {comment:(g('timestampLink')?g('timestampLink')+' ':'')+g('body'),user:{name:g('usernameLink')}}});
var d={v:1,url:location.href.split('?')[0],title:title,user:user,desc:desc.slice(0,8000),comments:cs};
var j=JSON.stringify(d);var b=btoa(unescape(encodeURIComponent(j))).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');
var u=${JSON.stringify(appUrl)}+'#import='+b;var w=window.open(u,'_blank');if(!w)location.href=u;}catch(e){alert('54VoMusic: '+e.message)}};
/* SoundCloud loads comments while you scroll: scroll down until no more arrive (max 15 s), then send */
var n=-1,same=0,t0=Date.now(),y0=window.scrollY;var note=document.createElement('div');note.textContent='54VoMusic: reading comments...';note.style.cssText='position:fixed;top:10px;right:10px;z-index:99999;background:#111;color:#fff;padding:8px 12px;border-radius:8px;font:14px sans-serif';document.body.appendChild(note);
var iv=setInterval(function(){var c=document.querySelectorAll('.commentItem').length;note.textContent='54VoMusic: reading comments... '+c;window.scrollTo(0,document.body.scrollHeight);if(c===n)same++;else{same=0;n=c}if(same>=4||Date.now()-t0>15000){clearInterval(iv);window.scrollTo(0,y0);note.remove();go()}},500);
})()`;
  return 'javascript:' + encodeURIComponent(js.replace(/\n/g, ''));
}

export function decodeImport(hash) {
  const m = String(hash || '').match(/#import=([\w-]+)/);
  if (!m) return null;
  const b = m[1].replace(/-/g, '+').replace(/_/g, '/');
  const json = decodeURIComponent(escape(atob(b + '==='.slice((b.length + 3) % 4))));
  return JSON.parse(json);
}

// page data -> a set (tracklist from the description and from comments that name a track; asked IDs listed)
export function setFromPage(d) {
  const ids = idComments(d.comments || []);
  const fromDesc = tracksFromText(d.desc || '');
  return {
    id: uid(), title: String(d.title || 'SoundCloud set').replace(/\s+by\s+[^|]+$/i, ''), dj: djFromTitle(d.title, d.user) || 'Unknown',
    url: d.url || '', source: 'soundcloud', tracks: fromDesc, ids,
    note: `From the SoundCloud page: ${fromDesc.length} tracks in the description, ${ids.filter((c) => c.kind === 'named').length} named and ${ids.filter((c) => c.kind === 'asked').length} asked IDs in the comments${d.user && d.user !== djFromTitle(d.title, d.user) ? `, uploaded by ${d.user}` : ''}`,
    added: Date.now(),
  };
}
