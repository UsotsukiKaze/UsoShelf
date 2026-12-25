// Offline application-update controls. No native installer or executable runs.
const {chromium}=require(process.env.JMSHELF_PLAYWRIGHT_PATH||'playwright')
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')

async function test(browser,mode) {
  const mobile=mode!=='pc'
  const web=mobile?process.env.JMSHELF_ANDROID_PUBLIC:path.resolve(__dirname,'../../public')
  const p=await browser.newPage({viewport:mobile?{width:390,height:844}:{width:1200,height:800},isMobile:mobile,hasTouch:mobile})
  p.setDefaultTimeout(5500)
  const errors=[], calls=[]
  p.on('pageerror', e=>errors.push(e.message))
  const base={currentVersion:'2.0.0-Beta12251008',latestVersion:'2.0.0',available:true,release:{releaseNotes:['更新验证']}}
  const status=state=>({...base,state,progress:state==='ready'?100:0})
  await p.route('**/*',async r=>{
    const key=new URL(r.request().url()).pathname
    if(key.startsWith('/api/')){
      calls.push(key)
      const data={
        '/api/app/update/check':status('available'),
        '/api/app/update/download':status(mode==='cached'?'ready':'downloading'),
        '/api/app/update':status('ready'),
        '/api/app/update/apply':{ok:true,packagePath:'/verified/test.apk'},
        '/api/comics':[], '/api/library-series':[], '/api/collections':[],
        '/api/home/recommendations':[], '/api/downloads':{items:[]},
        '/api/library-series/startup-check':{state:'complete',updates:[]}
      }
      if(key==='/api/app/update/apply' && mode==='tamper') return r.fulfill({status:400,json:{error:'APK 校验失败'}})
      if(key==='/api/app/update' && mode==='slow')await new Promise(resolve=>setTimeout(resolve,1050))
      return r.fulfill({json:data[key]||{}})
    }
    const file=path.join(web,key==='/'?'index.html':key)
    return fs.existsSync(file)?r.fulfill({path:file}):r.abort()
  })
  if(mobile)await p.addInitScript(mode=>{
    window.launches=[]
    window.AndroidBridge={isTestBuild:()=>true,installApk:file=>{
      window.launches.push(file)
      return JSON.stringify({state:['permission','denied'].includes(mode)&&window.launches.length===1?'permission':'launched'})
    }}
  },mode)
  try{
    await p.goto('http://127.0.0.1:18765/'+(mobile?'?platform=android':''))
    await p.waitForSelector('#app-update-new:not(.hidden)',{state:'attached'})
    await p.waitForTimeout(1300)
    if(mobile){
      await p.tap('#mobile-tabbar button:last-child')
      await p.tap('#open-settings')
      await p.tap('#app-update-check')
    }else await p.click('#app-update-new')
    if(mobile)assert(!/APK|校验/.test(await p.locator('#app-update-message').innerText()))
    await p.locator('#app-update-download').click()
    const count=()=>calls.filter(key=>key==='/api/app/update/apply').length
    if(!mobile){
      await p.waitForSelector('#app-update-apply')
      assert.equal(count(),0)
      await p.click('#app-update-apply')
      await p.waitForSelector('#confirm-dialog')
      await p.click('#confirm-accept')
      await p.waitForTimeout(450)
      assert.equal(count(),1)
    }else if(mode==='tamper'){
      await p.waitForFunction(()=>document.querySelector('#app-update-message').innerText.includes('失败'))
      assert.deepEqual(await p.evaluate(()=>window.launches),[])
    }else{
      await p.waitForFunction(()=>window.launches.length===1)
      if(mode==='denied'){
        await p.evaluate(()=>window.JmShelfInstallPermission(false))
        assert((await p.locator('#app-update-message').innerText()).includes('尚未授权'))
      }
      if(mode==='permission'){
        await p.evaluate(()=>window.JmShelfInstallPermission(true))
        await p.waitForFunction(()=>window.launches.length===2)
      }
      await p.waitForTimeout(850)
      const expected=mode==='permission'?2:1
      assert.equal(count(),expected)
      assert.deepEqual(await p.evaluate(()=>window.launches),Array(expected).fill('/verified/test.apk'))
      assert(await p.locator('#app-update-apply').isVisible())
      assert(!await p.locator('#confirm-dialog').isVisible())
      assert.equal(calls.filter(key=>key==='/api/app/update').length,mode==='cached'?0:1)
    }
    assert.deepEqual(errors,[])
    console.log('PASS',mode)
  }finally{await p.close()}
}
;(async()=>{
  const browser=await chromium.launch({channel:'msedge',headless:true})
  try {
    const results=await Promise.allSettled((process.env.JMSHELF_ANDROID_PUBLIC?['pc','slow','permission','cached','tamper','denied']:['pc']).map(mode=>test(browser,mode)))
    for(const r of results)if(r.status==='rejected'){console.error(r.reason);process.exitCode=1}
  } finally {await browser.close()}
})()
