// Bale always renders Markdown (no parse_mode): *bold*, _italic_.
// Dynamic text (names, project titles, user requests) must be escaped so
// stray markers never restyle a message or break its formatting.
export const escape=s=>String(s??'').replace(/([\\*_`\[\]])/g,'\\$1');
export const bold=s=>'*'+escape(s)+'*';
export const italic=s=>'_'+escape(s)+'_';
export const heading=s=>bold(s);
// Bold label, plain escaped value: *مرخصی معلق:* ۳
export const label=(name,value)=>'*'+escape(name)+':* '+escape(value);
export const bullet=s=>'• '+escape(s);
// Join non-empty sections with one blank line between them.
export const sections=(...parts)=>parts.filter(p=>p!==null&&p!==undefined&&String(p).trim()!=='').join('\n\n');
