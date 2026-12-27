// Run with Node/Playwright against the PC assets or a specified Android asset root.
const {chromium}=require(process.env.JMSHELF_PLAYWRIGHT_PATH||'playwright')
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict')
const root=path.resolve(__dirname,'../..')
const out=path.join(root,'build/favorite-previews')
fs.mkdirSync(out,{recursive:true})
async function test(browser,width){
 const mobile=width<800
 const web=mobile ? process.env.JMSHELF_ANDROID_PUBLIC : path.join(root,'public')
 const page=await browser.newPage({viewport:{width,height:width===320?620:820},isMobile:mobile,hasTouch:mobile})
 page.setDefaultTimeout(4200)
 const errors=[]
 page.on('pageerror',e=>{console.error(e.message);errors.push(e.message)})
 const names=['晚风经过海岸线','山与远方 · 云上的旅行','冬日来信','夏天的风','星夜日记','云端车站','海岛漫游','日光以北']
 const books=Array.from({length:30},(_,i)=>({
   id:'c'+i,displayName:names[i]||'插画作品集 · 第 '+(i+1)+' 册',title:names[i]||'画册',authors:[i===2?'白鹿':'山野绘本社'],pageCount:30+i,tags:['非H'],collections:[],sourceId:String(9000+i),coverPath:'fixture',progressPage:0
 }))
 if(!mobile){
   for(const n of [5,6])Object.assign(books[n],{remoteOnline:true,detailLoaded:true,isSourceSeries:n===6,episodeManifest:n===6?[{title:'第一话'},{title:'第二话'}]:[]})
 }
 const source={id:'subscription',kind:'source',memberIds:['c0'],members:[books[0]],displayName:names[0],displayAsSeries:false}
 const groups=mobile?[]:[source]
 let saved=false,folder=null
 const writes=[]
 const folders=[{id:'9',name:'旅行'}]
 await page.route('**/*',async route=>{
   const req=route.request(),u=new URL(req.url()),k=u.pathname
   if (k.startsWith('/media/')) {
     const i=(+k.split('/').pop().slice(1)||0)%5
     return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="180" height="240"><rect width="180" height="240" fill="'+['#467687','#c88e74','#65876d','#7475a0','#cf9d6e'][i]+'"/><circle cx="118" cy="64" r="34" fill="#ffe8bf"/><path fill="#253d4e" d="M0 170 70 80 180 190V240H0Z"/></svg>'})
   }
   if(k.startsWith('/api/')){
     const ids=saved?['9001']:[]
     if(k==='/api/provider/favorites/index')return route.fulfill({json:{ids,total:ids.length,folders,pages:1}})
     if(k==='/api/provider/favorites/9001/status')return route.fulfill({json:{albumId:'9001',favorite:saved}})
     if(k==='/api/provider/favorites/9001' && req.method()==='PUT'){
       const body=req.postDataJSON()
       assert.equal(body.username,'tester')
       writes.push(body)
       const changed=saved!==body.favorite
       saved=body.favorite
       folder=body.folderId
       return route.fulfill({json:{albumId:'9001',favorite:saved,changed,folderId:folder}})
     }
     if(k==='/api/provider/favorites/state')return route.fulfill({json:saved?[books[1]]:[]})
     if(k==='/api/provider/favorites'){
       const group=u.searchParams.get('folder')||'0'
       const visible=saved && (group==='0'||group===folder)
       return route.fulfill({json:{username:'tester',folder:group,folders,items:visible?[{albumId:'9001'}]:[],total:visible?1:0,localComics:visible?[books[1]]:[],remoteItems:[],page:1}})
     }
     const data={'/api/comics':books,'/api/library-series':groups,'/api/collections':[],'/api/downloads':{items:[]},'/api/provider/status':{available:true,version:'test',authenticated:true,username:'tester'},'/api/library-series/startup-check':{state:'complete',updates:[]},'/api/settings':{},'/api/online/categories':{items:[]},'/api/home/recommendations':[]}
     return route.fulfill({json:data[k]||{}})
   }
   const file=path.join(web,k==='/'?'index.html':k)
   return fs.existsSync(file)?route.fulfill({path:file}):route.abort()
 })
 const click=async sel=>{const target=page.locator(sel).first();if(mobile)await target.tap();else await target.click()}
 const shot=async tag=>{await page.waitForTimeout(450);await page.screenshot({path:path.join(out,tag+width+'.png')})}
 try{
   await page.addInitScript(theme=>localStorage.setItem('jmshelf-theme',theme),width===320?'dark':'light')
   await page.goto('http://127.0.0.1:18765/'+(mobile?'?platform=android':''))
   await page.waitForTimeout(1400)
   await click(mobile?'#mobile-tabbar button:nth-child(2)':'.nav-item[data-collection=""]')
   await click('#comic-grid [data-comic-id=c1]')
   const heart='#detail-form .jm-heart'
   await page.waitForSelector(heart+'[aria-pressed=false]')
   await click(heart)
   await page.waitForSelector(heart+'[aria-pressed=true]')
   await shot('saved')
   await click('.jm-feedback button')
   await page.getByRole('button',{name:'旅行',exact:true}).click()
   await page.waitForSelector('.jm-feedback:text("已移入收藏夹")')
   await click(heart)
   await click('.jm-feedback button')
   await page.waitForSelector(heart+'[aria-pressed=true]')
   assert.equal(folder,'9')
   assert.deepEqual(writes.map(x=>x.favorite),[true,true,false,true])
   await click('#detail-drawer [data-action=close-detail]')
   await click(mobile?'#mobile-tabbar button:nth-child(4)':'.jm-favorites-nav')
   await click('#jm-groups button:nth-child(2)')
   await page.waitForSelector('#jm-groups button:nth-child(2)[aria-pressed=true]')
   await page.waitForSelector('#comic-grid [data-comic-id=c1]')
   await shot('group')
   assert.deepEqual(errors,[])
   console.log('PASS',width)
 }catch(e){await shot('error');throw e}finally{await page.close()}
}
;(async()=>{
 const browser=await chromium.launch({channel:'msedge',headless:true})
 try{for(const width of process.argv.slice(2).map(Number).concat(process.argv.length>2?[]:[1280,...(process.env.JMSHELF_ANDROID_PUBLIC?[390,320]:[])]))await test(browser,width)}
 finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})