// Shared inline-keyboard primitives for every ui menu.
export const cb=(text,data)=>({text,callback_data:'v4:'+data});
export const board=(...inline_keyboard)=>({inline_keyboard});
