// Trang Chi nhánh: xuất PDF mã QR (hai bố cục, chọn phạm vi) và nút Tải PDF trong hộp mã QR của một chi nhánh.
const {chromium}=require('playwright');const fs=require('fs');
const BASE=process.env.BASE||'http://localhost:3400';const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const fails=[];const ok=(n,c)=>{console.log((c?'OK   ':'FAIL ')+n);if(!c)fails.push(n);};
(async()=>{
 const b=await chromium.launch();const ctx=await b.newContext({viewport:{width:1280,height:1000},acceptDownloads:true});const p=await ctx.newPage();const errs=[];p.on('pageerror',e=>errs.push(e.message));
 await p.goto(BASE+'/a/');await p.waitForSelector('form');await p.fill('[aria-label="Tài khoản hoặc email"]','QT0001');await p.fill('[aria-label="Mật khẩu"]','Admin@123');await p.click('button[type=submit]');await sleep(1500);
 await p.evaluate(()=>{location.hash='#/stores'});await sleep(1500);
 const dl=async(action)=>{const [d]=await Promise.all([p.waitForEvent('download',{timeout:15000}),action()]);const path=await d.path();return {name:d.suggestedFilename(),head:fs.readFileSync(path).subarray(0,5).toString()};};
 await p.click('#btn-qr-export');await sleep(400);
 ok('mở hộp Xuất PDF mã QR',await p.isVisible('#qr-export'));
 let r=await dl(()=>p.click('#qr-export button:has-text("Tạo file PDF")'));
 ok('xuất tất cả (mỗi chi nhánh một trang): file PDF có tên mã qr code và ngày',r.head==='%PDF-'&&/^ma-qr-code-\d{4}-\d{2}-\d{2}\.pdf$/.test(r.name));
 await sleep(500);await p.click('#btn-qr-export');await sleep(400);
 await p.click('#qr-export >> text=6 mã mỗi trang');await p.click('#qr-export >> text=Chọn từng chi nhánh');await sleep(300);
 await p.locator('#qr-export input[type=checkbox]').nth(0).check();await p.locator('#qr-export input[type=checkbox]').nth(1).check();await sleep(200);
 ok('hiện số chi nhánh đã chọn và số trang',await p.isVisible('#qr-export >> text=đã chọn 2')&&await p.isVisible('#qr-export >> text=File PDF có 1 trang cho 2 chi nhánh'));
 r=await dl(()=>p.click('#qr-export button:has-text("Tạo file PDF")'));
 ok('xuất 6 mã mỗi trang cho các chi nhánh đã chọn',r.head==='%PDF-'&&/^ma-qr-code-\d{4}-\d{2}-\d{2}\.pdf$/.test(r.name));
 await sleep(500);
 await p.click('[aria-label^="Mã QR dán cổng vào"] >> nth=0');await sleep(400);
 r=await dl(()=>p.click('button:has-text("Tải PDF")'));
 ok('Tải PDF từ hộp mã QR một chi nhánh: tên file có mã chi nhánh',r.head==='%PDF-'&&/^ma-qr-code-[A-Za-z0-9]+-\d{4}-\d{2}-\d{2}\.pdf$/.test(r.name));
 ok('không lỗi JS',errs.length===0);if(errs.length)console.log(errs);
 await b.close();console.log(fails.length?'FAILS: '+JSON.stringify(fails):'FAILS: []');process.exit(fails.length?1:0);
})().catch(e=>{console.error(e);process.exit(1)});
