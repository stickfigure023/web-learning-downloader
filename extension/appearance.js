const STORAGE_KEY='appearance';
const THEMES=new Set(['auto','light','dark']);
const FONT_SIZES=new Set(['small','normal','large','extra-large']);

export async function initAppearance(){
  const theme=document.getElementById('themeMode');
  const font=document.getElementById('fontSize');
  if(!theme||!font)return;

  function apply(appearance){
    theme.value=THEMES.has(appearance?.theme)?appearance.theme:'auto';
    font.value=FONT_SIZES.has(appearance?.font)?appearance.font:'normal';
    document.documentElement.dataset.theme=theme.value;
    document.documentElement.dataset.font=font.value;
  }

  const store=async()=>{
    const value={theme:theme.value,font:font.value};
    apply(value);
    try{await chrome.storage.local.set({[STORAGE_KEY]:value});}
    catch(error){console.warn('无法保存外观设置',error);}
  };
  try{apply((await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY]);}
  catch{apply();}
  theme.addEventListener('change',store);
  font.addEventListener('change',store);
  chrome.storage.onChanged.addListener(changes=>{
    if(changes[STORAGE_KEY])apply(changes[STORAGE_KEY].newValue);
  });
}
