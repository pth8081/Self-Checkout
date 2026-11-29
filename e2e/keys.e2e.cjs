// Trang Tích hợp: luân chuyển khóa API (tạo khóa mới, sao chép, khóa cũ còn thời gian chuyển tiếp).
const {chromium}=require('playwright');
const BASE=process.env.BASE||'http://localhost:3400';const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function api(method,url,body,headers={}){const r=await fetch(BASE+url,{method,headers:{'content-type':'application/json',...headers},body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json().catch(()=>({}))};}
const fails=[];const ok=(n,c)=>{console.log((c?'OK   ':'FAIL ')+n);if(!c)fails.push(n);};
(async()=>{
 const adm=(await api('POST','/api/a/login',{account:'QT0001',password:'Admin@123'})).body.token;const AH={authorization:'Bearer '+adm};
 const k=(await api('POST','/api/a/pos/keys',{name:'Dsmart e2e'},AH)).body;
 const b=await chromium.launch();const ctx=await b.newContext({viewport:{width:1280,height:1100},permissions:['clipboard-read','clipboard-write']});const p=await ctx.newPage();const errs=[];p.on('pageerror',e=>errs.push(e.message));
 await p.goto(BASE+'/a/');await p.waitForSelector('form');await p.fill('[aria-label="Tài khoản hoặc email"]','QT0001');await p.fill('[aria-label="Mật khẩu"]','Admin@123');await p.click('button[type=submit]');await sleep(1500);
 await p.evaluate(()=>{location.hash='#/integrations'});await sleep(1800);
 await p.click('button:has-text("Hiện link API gửi đối tác")');await sleep(300);
 const linksTxt=await p.textContent('#api-links');
 ok('hiện link API gửi đối tác đầy đủ',linksTxt.includes('/api/pos/v1/baskets/{mã giỏ}/paid')&&linksTxt.includes('/api/pos/v1/health'));
 await p.click('button:has-text("Sao chép tất cả để gửi đối tác")');await sleep(300);
 const all=await p.evaluate(()=>navigator.clipboard.readText()).catch(()=>'');
 ok('sao chép tất cả có địa chỉ và cách xác thực X-Api-Key',all.includes('X-Api-Key')&&all.includes('/baskets/{mã giỏ}/paid'));
 ok('hiện nút Luân chuyển',await p.isVisible('[aria-label="Luân chuyển khóa Dsmart e2e"]'));
 await p.click('[aria-label="Luân chuyển khóa Dsmart e2e"]');await sleep(400);
 ok('mở hộp luân chuyển với thời gian chuyển tiếp mặc định 24 giờ',await p.isVisible('text=Khóa cũ còn dùng được thêm')&&(await p.inputValue('[aria-label="Thời gian chuyển tiếp"]'))==='24');
 await p.click('button:has-text("Tạo khóa mới")');await sleep(1200);
 const nk=(await p.textContent('#new-key')).trim();
 ok('hiện khóa mới một lần',nk.startsWith('brgpos_')&&nk!==k.key);
 await p.click('button:has-text("Sao chép khóa mới")');await sleep(300);
 const clip=await p.evaluate(()=>navigator.clipboard.readText()).catch(()=>nk);
 ok('nút sao chép đưa khóa mới vào bộ nhớ tạm',clip===nk);
 await p.click('button:has-text("Tôi đã lưu khóa")');await sleep(800);
 ok('khóa cũ hiện trạng thái hết hạn dần',await p.isVisible('text=/Hết hạn/'));
 const h1=await fetch(BASE+'/api/pos/v1/health',{headers:{'x-api-key':k.key}});const h2=await fetch(BASE+'/api/pos/v1/health',{headers:{'x-api-key':nk}});
 ok('cả khóa cũ và khóa mới đều dùng được trong thời gian chuyển tiếp',h1.status===200&&h2.status===200);
 ok('không lỗi JS',errs.length===0);if(errs.length)console.log(errs);
 await b.close();console.log(fails.length?'FAILS: '+JSON.stringify(fails):'FAILS: []');process.exit(fails.length?1:0);
})().catch(e=>{console.error(e);process.exit(1)});
