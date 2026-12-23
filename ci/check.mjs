// Uses the app on an emulator with made up shop data; nothing reaches the real server
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { _android } from 'playwright-core'
const PKG = 'pk.rxpro.dukaan'
const adb = (...a) => execFileSync('adb', a, { maxBuffer: 5e7 })
const sh = (c) => adb('shell', c).toString()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
fs.mkdirSync('ci/shots', { recursive: true })
let n = 0
const shot = async (name) => { await sleep(1200); fs.writeFileSync(`ci/shots/${String(++n).padStart(2, '0')}-${name}.png`, adb('exec-out', 'screencap', '-p')) }
let failed = 0
const check = (ok, what) => { console.log(ok ? 'ok  ' : 'FAIL', what); if (!ok) failed++ }
const step = async (name, f) => { try { await f() } catch (e) { check(false, `${name}: ${e.message.split('\n')[0]}`); await shot(`FAIL-${name}`) } }

const today = new Date().toISOString().slice(0, 10)
const med = (id, name, sale) => ({ k: `m${id}`, id, name, default_unit: 'STRIP', pieces_per_strip: 10, strips_per_box: 10, purchase_price: sale * .8, sale_price: sale, min_sale_price: 0, reorder_level: 50, current_stock: 300 - id * 90, sellable_stock: 300 - id * 90, is_active: 1, box_enabled: 0, box_sale_price: 0 })
const P = { net_sales: 1846000, bill_count: 37, credit_total: 120000, cash_total: 1726000, total_returns: 0, profit: 350740 }
const data = {
  items: [med(1, 'Panadol 500mg', 350), med(2, 'Brufen 400mg', 480), med(3, 'Flagyl 400mg', 320), { k: 'c1', id: 1, name: 'Ahmed Raza', phone: '0300-0000001', current_balance: 40000, credit_limit: 0 }],
  summary: { shop: { name: 'Al-Shifa Medical Store', phone: '0300-0000000' }, tax_rate: 0, loose: { round: 1, extra: 0 }, blocked: false, date: today, periods: { today: P, yesterday: P, week: P, month: P, last_month: P }, by_day: [{ date: today, total: 1846000 }], bills: [], expired: { count: 0, list: [] }, expiring: { count: 0, list: [] }, users: [] }
}
let rev = 1, seen = 0; const work = []   // seen: WebView 83 hides the request body from the test
const answer = {
  rxpro_owner_login: () => ({ token: 't'.repeat(64) }), rxpro_owner_logout: () => ({}), rxpro_owner_cancel: () => true,
  rxpro_owner_do: (a = { p_id: 'x', p_action: 'sale', p_args: {} }) => { work.push({ id: a.p_id, action: a.p_action, args: a.p_args, status: 'done', result: { success: true, billNumber: 'RX-TEST-1' }, created_at: new Date().toISOString(), rev: ++rev }); return {} },
  rxpro_owner_data: (a = { p_rev: seen }) => (seen = rev, { rev, now: new Date().toISOString(), last_sync: new Date().toISOString(), items: a.p_rev < 1 ? data.items : [], summary: a.p_rev < 1 ? data.summary : null, commands: work.filter((w) => w.rev > a.p_rev) })
}
const [device] = await _android.devices()
device.setDefaultTimeout(60000)
const errors = []
async function page() {
  const p = await (await device.webView({ pkg: PKG })).page()
  p.setDefaultTimeout(20000)
  p.on('pageerror', (e) => errors.push(e.message))
  return p
}
adb('install', '-r', 'ci/app.apk')
sh('settings put global hide_error_dialogs 1; settings put global window_animation_scale 0; settings put global transition_animation_scale 0')
await sleep(20000)   // a phone that has just started is still busy
sh('logcat -c')
sh(`am start -W -n ${PKG}/.MainActivity`)
let p = await page()
await p.route('https://fkhhoskbxjbxktcoelvs.supabase.co/**', async (r) => {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
  if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 200, headers: cors })
  const name = r.request().url().split('/').pop()
  let body = r.request().postDataJSON() ?? undefined
  if (!body && name === 'rxpro_owner_do') { const w = await p.evaluate(() => JSON.parse(localStorage.getItem('rxpro-shop-outbox'))[0]); body = { p_id: w.id, p_action: w.action, p_args: w.args } }
  return r.fulfill({ status: 200, headers: cors, json: answer[name](body) })
})
const btn = (name) => p.getByRole('button', { name })
const tab = (name) => p.locator('nav').getByRole('button', { name }).click()
console.log(await p.evaluate(() => navigator.userAgent))
await shot('login')
if (/Chrome\/83/.test(await p.evaluate(() => navigator.userAgent))) globalThis.old = true
await step('login', async () => {
  await p.getByLabel('Shop ID').fill('1234567'); await p.getByLabel('Online password').fill('something'); await btn('Dukaan kholein').click()
  await p.getByText('14 din ki sale').waitFor(); await shot('hisaab'); check(true, 'login and figures')
  check(await p.getByText('Android app download karein').count() === 0, 'no download button inside the app')
})
await step('bill', async () => {
  await tab('Bill'); await p.getByLabel('Dawai dhoondein').fill('pana'); await btn(/^Panadol/).click(); await btn('Abhi strip, badlein').click(); await btn('7 goli').click(); await shot('bill')
  await btn('Bill banayein').click(); await shot('bill-sheet'); sh('input keyevent 4'); await sleep(1500)
  check(await p.getByRole('dialog').count() === 0 && await btn('Bill banayein').isVisible(), 'Back closes the sheet only')
  await btn('Bill banayein').click(); await btn('Naqad bill').click(); await p.getByText('Bill ban gaya: RX-TEST-1').waitFor(); check(true, 'bill made'); await shot('bill-done')
})
await step('camera', async () => {
  await btn('Scan').click(); await sleep(3000); await shot('camera-permission')
  const box = sh('uiautomator dump /sdcard/u.xml >/dev/null; cat /sdcard/u.xml').match(/permission_allow_(?:foreground_only_)?button"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)
  sh(`input tap ${(+box[1] + +box[3]) / 2 | 0} ${(+box[2] + +box[4]) / 2 | 0}`)
  await p.waitForFunction(() => document.querySelector('video')?.videoWidth > 0); await shot('camera'); check(true, 'camera picture')
  sh('input keyevent 4'); await sleep(1500); check(await p.locator('video').count() === 0, 'Back closes the camera')
})
await step('whatsapp', async () => {
  p.getByRole('link', { name: 'Bill WhatsApp karein' }).first().evaluate((a) => { setTimeout(() => a.click()) }).catch(() => {}); await sleep(6000)
  const acts = sh('dumpsys activity activities')
  check(/topResumedActivity.*chrome|dat=https:\/\/wa\.me/.test(acts), 'WhatsApp link leaves the app'); console.log(acts.match(/.*wa\.me.*/g)?.slice(0, 3).join('\n').replace(/^/gm, 'AMLOG ')); await shot('whatsapp')
  check(await p.evaluate(() => location.hostname) === 'localhost', 'the app itself stays where it was')
  sh(`am start -n ${PKG}/.MainActivity`); await sleep(3000)
  const [, W, H] = sh('wm size').match(/(\d+)x(\d+)/); sh(`input tap ${Math.round(W * .835)} ${Math.round(H * .206)}`); await sleep(4000); await shot('scan-after-whatsapp')
  check(await p.locator('video').count() === 1, 'app still answers touches after WhatsApp'); sh('input keyevent 4'); await sleep(1500)
})
await step('back', async () => {
  sh('input keyevent 4'); await p.getByText('14 din ki sale').waitFor(); check(true, 'Back goes to Hisaab')
  sh('input keyevent 4'); await sleep(2000); check(!sh('dumpsys window').match(/mCurrentFocus.*/)?.[0].includes(PKG), 'Back on Hisaab leaves the app')
})
await step('offline', async () => {
  sh('svc wifi disable; svc data disable'); sh(`am force-stop ${PKG}`); await sleep(3000); sh(`am start -W -n ${PKG}/.MainActivity`); p = await page()
  await p.getByText('Internet nahi. Yeh hisaab').waitFor(); await p.getByText('14 din ki sale').waitFor(); check(true, 'opens without internet'); await shot('offline')
  await tab('Aur'); await btn('Dark').click(); await shot('aur-dark')
})
await step('lock', async () => {
  await p.getByRole('switch').click(); await p.getByText('Pehle phone ki apni Settings').waitFor(); check(true, 'asks for a phone lock first')
  sh('locksettings set-pin 1111'); await sleep(1000)
  await p.getByRole('switch').click(); await sleep(3000); await shot('lock-prompt'); sh('input text 1111'); sh('input keyevent 66'); await sleep(3000)
  check(await p.getByRole('switch').getAttribute('aria-checked') === 'true', 'lock switched on')
  sh(`am force-stop ${PKG}`); await sleep(2000); sh(`am start -W -n ${PKG}/.MainActivity`); await sleep(5000); await shot('locked')
  p = await page(); check(await p.getByText('RxPro lock hai').isVisible() && !await p.locator('nav').isVisible(), 'figures hidden while locked')
  sh('input text 1111'); sh('input keyevent 66'); await p.getByText('14 din ki sale').waitFor(); check(true, 'PIN opens it'); await shot('unlocked')
})
check(errors.length === 0, `page errors: ${errors.join('; ') || 'none'}`)
console.log(sh('logcat -d -b crash | tail -30').replace(/^/gm, 'CRASHLOG '))
console.log(sh('logcat -d | grep -E "ActivityManager|ActivityTaskManager" | grep rxpro | tail -25').replace(/^/gm, 'AMLOG '))
await device.close()
process.exit(failed ? 1 : 0)
