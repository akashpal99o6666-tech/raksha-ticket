/* RAKSHA-TICKET demo. Local-only signatures and duplicate detection. */
const $ = (id) => document.getElementById(id);
const STORE = "raksha_ticket_demo_v1";
let cameraStream = null;
let detector = null;
let scanLoop = null;

function loadState() {
  try { return JSON.parse(localStorage.getItem(STORE)) || { tickets: [], scans: [], used: [] }; }
  catch { return { tickets: [], scans: [], used: [] }; }
}
let state = loadState();
function save() { localStorage.setItem(STORE, JSON.stringify(state)); updateStats(); renderHistory(); }
function id() { return "RT-" + new Date().toISOString().slice(2,10).replaceAll("-","") + "-" + crypto.randomUUID().slice(0,8).toUpperCase(); }
function esc(v) { return String(v ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c])); }
function toast(msg) { const t=$("toast"); t.textContent=msg; t.classList.add("show"); setTimeout(()=>t.classList.remove("show"),2400); }
function canonical(obj) { return JSON.stringify(obj, Object.keys(obj).sort()); }
async function getKeyPair() {
  const saved = localStorage.getItem("raksha_demo_keys");
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      const privateKey = await crypto.subtle.importKey("jwk", parsed.privateKey, {name:"ECDSA",namedCurve:"P-256"}, true, ["sign"]);
      const publicKey = await crypto.subtle.importKey("jwk", parsed.publicKey, {name:"ECDSA",namedCurve:"P-256"}, true, ["verify"]);
      return { privateKey, publicKey };
    } catch {}
  }
  const pair = await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"}, true, ["sign","verify"]);
  const privateKey = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const publicKey = await crypto.subtle.exportKey("jwk", pair.publicKey);
  localStorage.setItem("raksha_demo_keys", JSON.stringify({privateKey, publicKey}));
  return pair;
}
async function signTicket(ticket) {
  const pair = await getKeyPair();
  const data = new TextEncoder().encode(JSON.stringify(ticket));
  const signature = await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"}, pair.privateKey, data);
  return { signature: toBase64(new Uint8Array(signature)), publicKey: await crypto.subtle.exportKey("jwk", pair.publicKey) };
}
function toBase64(bytes) { let s=""; bytes.forEach(b=>s+=String.fromCharCode(b)); return btoa(s); }
function fromBase64(s) { return Uint8Array.from(atob(s), c=>c.charCodeAt(0)); }
async function verifySignature(ticket, signature, jwk) {
  try {
    const key = await crypto.subtle.importKey("jwk", jwk, {name:"ECDSA",namedCurve:"P-256"}, false, ["verify"]);
    return await crypto.subtle.verify({name:"ECDSA",hash:"SHA-256"}, key, fromBase64(signature), new TextEncoder().encode(JSON.stringify(ticket)));
  } catch { return false; }
}
function payloadFor(record) { return JSON.stringify({ app:"RAKSHA-TICKET-DEMO", ticket:record.ticket, signature:record.signature, publicKey:record.publicKey }); }
function showView(view) {
  document.querySelectorAll(".view").forEach(el=>el.classList.add("hidden"));
  $(view+"View").classList.remove("hidden");
  document.querySelectorAll(".tab").forEach(b=>b.classList.toggle("active", b.dataset.view===view));
  if(view==="history") renderHistory();
}
document.querySelectorAll(".tab").forEach(b=>b.addEventListener("click",()=>showView(b.dataset.view)));
$("goVerify").addEventListener("click",()=>{ $("payloadInput").value = $("ticketResult").dataset.payload || ""; showView("verify"); });
$("ticketForm").addEventListener("submit", async (e)=>{
  e.preventDefault();
  if(!crypto.subtle){ toast("Secure cryptography is unavailable in this browser."); return; }
  const from=$("fromStation").value.trim(), to=$("toStation").value.trim();
  if(from.toLowerCase()===to.toLowerCase()){ toast("From and To stations must be different."); return; }
  const ticket = {
    id:id(), passenger:$("passenger").value.trim(), from, to,
    journeyDate:$("journeyDate").value, trainNo:$("trainNo").value.trim(),
    travelClass:$("travelClass").value, seat:$("seat").value.trim(),
    issuedAt:new Date().toISOString(), demo:true
  };
  try {
    const signed=await signTicket(ticket);
    const record={ticket,signature:signed.signature,publicKey:signed.publicKey};
    state.tickets.unshift(record); save();
    const payload=payloadFor(record);
    $("resultId").textContent=ticket.id;
    $("ticketDetails").innerHTML = [
      ["Passenger",ticket.passenger],["Journey",ticket.from+" → "+ticket.to],
      ["Date",ticket.journeyDate],["Train",ticket.trainNo],
      ["Class",ticket.travelClass],["Seat / coach",ticket.seat||"Not assigned"]
    ].map(([k,v])=>`<div class="detail"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join("");
    $("qrcode").innerHTML="";
    if(window.QRCode) new QRCode($("qrcode"),{text:payload,width:170,height:170,correctLevel:QRCode.CorrectLevel.M});
    else $("qrcode").textContent="QR library unavailable. Copy payload from Verify screen after tapping Go to verification.";
    $("ticketResult").dataset.payload=payload;
    $("ticketResult").classList.remove("hidden");
    updateStats(); toast("Demo ticket generated and signed.");
  } catch(err) { console.error(err); toast("Could not sign ticket. Please retry."); }
});
$("verifyBtn").addEventListener("click", async ()=> {
  const raw=$("payloadInput").value.trim();
  if(!raw){toast("Scan a QR code or paste its payload first.");return;}
  let obj;
  try { obj=JSON.parse(raw); } catch { showVerify(false,"INVALID QR DATA","The pasted content is not valid ticket data."); return; }
  if(obj.app!=="RAKSHA-TICKET-DEMO"||!obj.ticket||!obj.signature||!obj.publicKey){showVerify(false,"NOT A RAKSHA TICKET","This QR payload is not a supported RAKSHA-TICKET demo ticket.");return;}
  const valid=await verifySignature(obj.ticket,obj.signature,obj.publicKey);
  const t=obj.ticket;
  if(!valid){logScan(t.id||"unknown","INVALID","Signature verification failed");showVerify(false,"INVALID SIGNATURE","Ticket data may have been changed or the signature is not valid.");return;}
  if(t.demo!==true){showVerify(false,"INVALID FORMAT","This demo only verifies its own demo ticket format.");return;}
  if(state.used.includes(t.id)){logScan(t.id,"REPEAT","Ticket was already marked used on this device");showVerify(false,"REPEAT USE DETECTED","This ticket has already been marked used in this device's local records.");return;}
  const dateState = t.journeyDate < new Date().toISOString().slice(0,10) ? "PAST JOURNEY DATE" : "SIGNATURE VALID";
  logScan(t.id,"VALID",dateState);
  showVerify(true,dateState,`${t.passenger} • ${t.from} to ${t.to} • Train ${t.trainNo}. This is a locally verified demo signature.`,t);
});
function showVerify(ok,title,desc,ticket){
  const el=$("verifyResult"); el.className="verify-result "+(ok?"good":"bad");
  el.innerHTML=`<strong>${esc(title)}</strong>${esc(desc)}${ticket?`<p style="margin:10px 0 0;color:#9fb5c7">Ticket ID: ${esc(ticket.id)}</p><button id="markUsed" class="secondary full" type="button">Mark ticket as used</button>`:""}`;
  el.classList.remove("hidden");
  if(ticket) $("markUsed").addEventListener("click",()=>{if(!state.used.includes(ticket.id))state.used.push(ticket.id);logScan(ticket.id,"USED","Marked used on this device");save();toast("Ticket marked as used locally.");$("markUsed").disabled=true;});
}
function logScan(ticketId,result,note){state.scans.unshift({ticketId,result,note,at:new Date().toISOString()});save();}
async function startCamera(){
  if(!navigator.mediaDevices?.getUserMedia){toast("Camera scanning is not supported here. Paste QR text instead.");return;}
  if(!("BarcodeDetector" in window)){toast("This browser has no built-in QR detector. Paste QR text instead.");return;}
  try{
    detector=new BarcodeDetector({formats:["qr_code"]});
    cameraStream=await navigator.mediaDevices.getUserMedia({video:{facingMode:"environment"},audio:false});
    $("camera").srcObject=cameraStream; await $("camera").play(); $("camera").classList.add("on");$("cameraPlaceholder").classList.add("hidden");
    $("startScan").disabled=true;$("stopScan").disabled=false;
    scanLoop=setInterval(async()=>{try{const codes=await detector.detect($("camera"));if(codes.length){$("payloadInput").value=codes[0].rawValue;stopCamera();toast("QR captured. Tap Verify ticket.");}}catch(e){}},650);
  }catch(e){toast("Camera permission denied or camera unavailable.");}
}
function stopCamera(){if(scanLoop)clearInterval(scanLoop);scanLoop=null;if(cameraStream)cameraStream.getTracks().forEach(t=>t.stop());cameraStream=null;$("camera").classList.remove("on");$("camera").srcObject=null;$("cameraPlaceholder").classList.remove("hidden");$("startScan").disabled=false;$("stopScan").disabled=true;}
$("startScan").addEventListener("click",startCamera);$("stopScan").addEventListener("click",stopCamera);
function renderHistory(){
  const list=$("historyList");const rows=[...state.scans].slice(0,50);
  if(!rows.length){list.innerHTML='<p class="hint">No verification activity yet.</p>';return;}
  list.innerHTML=rows.map(r=>`<div class="history-item"><strong>${esc(r.result)} — ${esc(r.ticketId)}</strong><span>${esc(r.note)} • ${new Date(r.at).toLocaleString()}</span></div>`).join("");
}
function updateStats(){$("ticketCount").textContent=state.tickets.length;$("scanCount").textContent=state.scans.length;$("usedCount").textContent=state.used.length;}
$("exportCsv").addEventListener("click",()=>{
  const rows=[["Ticket ID","Result","Note","Time"],...state.scans.map(s=>[s.ticketId,s.result,s.note,s.at])];
  const csv=rows.map(row=>row.map(v=>'"'+String(v).replaceAll('"','""')+'"').join(",")).join("\n");
  const blob=new Blob([csv],{type:"text/csv"});const url=URL.createObjectURL(blob);const a=document.createElement("a");a.href=url;a.download="raksha-ticket-history.csv";a.click();URL.revokeObjectURL(url);
});
$("clearHistory").addEventListener("click",()=>{if(confirm("Clear all local ticket and scan records on this device?")){state={tickets:[],scans:[],used:[]};save();$("ticketResult").classList.add("hidden");toast("Local records cleared.");}});
const today=new Date();$("journeyDate").min=today.toISOString().slice(0,10);$("journeyDate").value=today.toISOString().slice(0,10);
updateStats();renderHistory();
window.addEventListener("beforeunload",stopCamera);
