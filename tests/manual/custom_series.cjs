// Run with Node/Playwright against the PC assets or a specified Android asset root.
const {chromium}=require(process.env.JMSHELF_PLAYWRIGHT_PATH||'playwright')
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict')
const root=path.resolve(__dirname,'../..')
const out=path.join(root,'build/series-previews')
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
 await page.route('**/*',async route=>{
   const req=route.request(),u=new URL(req.url()),k=u.pathname
   if (k.startsWith('/media/')) {
     const i=(+k.split('/').pop().slice(1)||0)%5
     return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="180" height="240"><rect width="180" height="240" fill="'+['#467687','#c88e74','#65876d','#7475a0','#cf9d6e'][i]+'"/><circle cx="118" cy="64" r="34" fill="#ffe8bf"/><path fill="#253d4e" d="M0 170 70 80 180 190V240H0Z"/></svg>'})
   }
   if(k.startsWith('/api/')){
     if(k==='/api/library-series' && req.method()==='POST' || k==='/api/library-series/self' && req.method()==='PATCH'){
       const body=req.postDataJSON(),i=groups.findIndex(g=>g.id==='self')
       const ids=body.comicIds||groups[i].memberIds
       const g={id:'self',kind:'custom',displayName:body.name,customName:body.name,memberIds:ids,members:ids.map(id=>books.find(b=>b.id===id)),resumeComicId:ids[0]}
       if(i<0)groups.unshift(g);else groups[i]=g
       return route.fulfill({json:g})
     }
     if(req.method()==='DELETE'){
       assert.equal(k+u.search,'/api/library-series/self')
       groups.splice(groups.findIndex(g=>g.id==='self'),1)
     }
     const data={'/api/comics':books,'/api/library-series':groups,'/api/collections':[],'/api/downloads':{items:[]},'/api/provider/status':{available:true,version:'test'},'/api/library-series/startup-check':{state:'complete',updates:[]},'/api/settings':{},'/api/online/categories':{items:[]},'/api/home/recommendations':[]}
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
   await click('#quick-add-ball')
   await page.locator('#context-menu button').filter({hasText:'添加系列'}).click()
   await page.waitForSelector('#series-candidate-list button')
   assert.equal(await page.locator('.series-candidate').count(),30)
   await page.fill('#series-name','沿途风景')
   await page.fill('#series-search','白鹿')
   assert.equal(await page.locator('.series-candidate').count(),1)
   await click('.series-candidate')
   await page.fill('#series-search','')
   for(const id of [0,3,4])await click('.series-candidate[data-comic-id=c'+id+']')
   await shot('choose')
   if(mobile)await click('.series-tabs button[data-pane=order]')
   const slot = n=>page.locator('.series-order-slot').nth(n)
   async function drag(x,y,endX,endY) {
     if (!mobile){await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(endX,endY,{steps:12});await page.mouse.up();return}
     const session=await page.context().newCDPSession(page)
     const send=(type,touchPoints)=>session.send('Input.dispatchTouchEvent',{type,touchPoints})
     await send('touchStart',[{x,y}])
     for(let n=1;n<=10;n++){await send('touchMove',[{x:x+(endX-x)*n/10,y:y+(endY-y)*n/10}]);await page.waitForTimeout(20)}
     await send('touchEnd',[]);await session.detach()
   }
   await page.waitForTimeout(300)
   assert(await slot(0).locator('.series-grip .icon').evaluate(e=>getComputedStyle(e).webkitMaskImage.includes('menu.svg')))
   const handle=await slot(1).locator('.series-grip').boundingBox(), first=await slot(0).boundingBox()
   await drag(handle.x+handle.width/2,handle.y+handle.height/2,handle.x+20,first.y+first.height/2-4)
   await page.waitForTimeout(250)
   assert.equal(await slot(0).getAttribute('data-member'),'c0')
   await slot(3).scrollIntoViewIfNeeded()
   if(mobile){
    const row=await slot(3).boundingBox()
    await drag(row.x+row.width*.7,row.y+24,row.x+26,row.y+24)
    await page.waitForSelector('.series-order-slot.is-revealed')
   }else await slot(3).hover()
   await shot('remove')
   await click('.series-order-slot:last-child .series-remove')
   await shot('arrange')
   await click('#series-builder-form [type=submit]')
   await page.waitForSelector('.series-card')
   assert.deepEqual(groups[0].memberIds,['c0','c2','c3'])
   const layers=page.locator('.series-card .series-cover-layer')
   const rating=page.locator('#series-edit-rating select')
   const stored=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('mobile.ratings')||'{}')['group:self'])
   if(mobile){
     await page.waitForTimeout(2600)
     await shot('stack')
     assert.equal(await layers.count(),3)
     assert.deepEqual(await layers.evaluateAll(rows=>rows.map(e=>new URL(e.querySelector('img').src).pathname.split('/').at(-1))),['c0','c2','c3'])
     assert(await layers.evaluateAll(rows=>rows.every((e,i)=>{
       const b=e.getBoundingClientRect(),card=e.parentNode.getBoundingClientRect()
       if(b.left<card.left-.1||b.right>card.right+.1||b.top<card.top-.1||b.bottom>card.bottom+.1)return false
       if(!i)return true
       const prev=rows[i-1].getBoundingClientRect()
       return prev.top>b.top && prev.right<b.right && +getComputedStyle(rows[i-1]).zIndex>+getComputedStyle(e).zIndex
     })))
   }
   await click('.series-card')
   await shot('details')
   if(mobile)assert.equal(await page.locator('#series-dialog .rating-picker').count(),0)
   assert.equal(await page.locator('.custom-volume').count(),3)
   if(mobile)assert(await page.locator('.custom-volume').evaluateAll(rows=>rows.every(e=>e.offsetWidth>240)))
   await click('#series-edit')
   await page.waitForSelector('#series-name')
   assert.equal(await page.inputValue('#series-name'),'沿途风景')
   if(mobile){
     await shot('editRating')
     assert.equal(await rating.locator('option:checked').innerText(),'自动 · 非H')
     await rating.selectOption({label:'R18'})
     await click('[data-close-modal=series-builder-dialog]')
     await page.waitForSelector('#series-builder-dialog.hidden',{state:'attached'})
     assert.equal(await stored(),undefined)
     await click('.series-card')
     await click('#series-edit')
     assert.equal(await rating.locator('option:checked').innerText(),'自动 · 非H')
     await rating.selectOption({label:'R18'})
   }
   await page.fill('#series-name','沿途风景 · 上卷')
   await click('#series-builder-form [type=submit]')
   await page.waitForSelector('#series-dialog:not(.hidden) #series-title')
   assert.equal(await page.locator('#series-title').innerText(),'沿途风景 · 上卷')
   if(mobile){
     assert.equal(await stored(),false)
     await click('#series-edit')
     assert.equal(await rating.locator('option:checked').innerText(),'R18')
     await rating.selectOption({index:0})
     await slot(1).locator('.series-grip').press('ArrowUp')
     await click('#series-builder-form [type=submit]')
     await page.waitForSelector('#series-dialog:not(.hidden) #series-title')
     assert.equal(await stored(),undefined)
     assert((await layers.first().locator('img').getAttribute('src')).includes('/c2?'))
   }
   const dissolve='[data-action=dissolve-series]:visible'
   const dialog=mobile?'.m-delete':'#confirm-dialog'
   const slider=mobile?'.m-delete [role=slider]':'#delete-handle'
   async function slide(right){
     await page.waitForSelector(slider)
     await page.waitForTimeout(430)
     const h=await page.locator(slider).boundingBox()
     const path=await page.locator(slider).evaluate(e=>e.parentElement.getBoundingClientRect().toJSON())
     await drag(h.x+h.width/2,h.y+h.height/2,(right?path.right:path.left)+h.width/2,h.y+h.height/2)
   }
   assert(await page.locator(dissolve+' .icon-trash').isVisible())
   await click(dissolve)
   await slide(false)
   await page.waitForSelector(dialog,{state:'hidden'})
   assert.equal(await page.locator('.series-card').count(),1)
   await click('.series-card')
   await click(dissolve)
   await shot('dissolve')
   assert((await page.locator(dialog).innerText()).includes('保留'))
   assert(!(await page.locator(dialog).innerText()).includes('删除'))
   await slide(true)
   await page.waitForSelector('.series-card',{state:'detached'})
   assert.equal(await page.locator('.comic-card').count(),30)
   if(!mobile){
     await page.waitForTimeout(3900)
     for(const n of [5,6]){
       await click('.comic-card[data-comic-id=c'+n+']')
       await page.waitForSelector('#detail-drawer.open #detail-favorite-download')
       await shot(n===5?'online':'chapters')
       const add=await page.locator('#detail-favorite-add').boundingBox(),download=await page.locator('#detail-favorite-download').boundingBox()
       assert.equal(add.height,download.height)
       assert.equal(add.y,download.y)
       const heart=await page.locator('#detail-form .jm-heart').boundingBox()
       assert.equal(heart.height,download.height)
       assert.equal(heart.y,download.y)
       assert.equal(heart.x+heart.width,download.x)
       assert(heart.width>=44 && download.width>=44 && add.x+add.width<=heart.x)
       await click('#detail-drawer .drawer-close')
       await page.waitForTimeout(420)
     }
   }
   assert.deepEqual(errors,[])
   console.log('PASS',width)
 }catch(e){await shot('error');throw e}finally{await page.close()}
}
;(async()=>{
 const browser=await chromium.launch({channel:'msedge',headless:true})
 try{for(const width of process.argv.slice(2).map(Number).concat(process.argv.length>2?[]:[1280,...(process.env.JMSHELF_ANDROID_PUBLIC?[390,320]:[])]))await test(browser,width)}
 finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})