/** Only open the service's official account and authorization pages, never an arbitrary URL. */
export const CLOUD_ACCOUNT_PAGES={
 zotero:'https://www.zotero.org/settings/keys/new',
 zoteroKeys:'https://www.zotero.org/settings/keys',
 nutstore:'https://www.jianguoyun.com/d/login',
 nutstoreHelp:'https://help.jianguoyun.com/?p=2064',
} as const

export async function openCloudAccountPage(page:keyof typeof CLOUD_ACCOUNT_PAGES){
 const url=CLOUD_ACCOUNT_PAGES[page]
 const native=(window as any).__TAURI_INTERNALS__?.invoke
 if(native){
  // Do not navigate the app's WebView to a login page. Opening an official
  // site in the system browser preserves the current form and its trust boundary.
  await native('plugin:opener|open_url',{url})
 }else window.open(url,'_blank','noopener,noreferrer')
}

export function openCloudLibraryPage(view:'zotero'|'nutstore'){
 const url=new URL(window.location.href)
 for(const key of ['p','v','id','sid','rename','kind'])url.searchParams.delete(key)
 url.searchParams.set('view',view);url.hash=''
 if(url.href!==window.location.href)window.history.pushState({},'',url)
 window.dispatchEvent(new PopStateEvent('popstate'))
}
