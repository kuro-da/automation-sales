import { openSea } from "./sea";
import * as T from "three";
import {medicosPlayer} from "../../src/components/medicosPlayer";
import {CAST} from "../../src/lib/cast";
import {STAFF} from "../../src/lib/staff";

const worlds=["gods","agency","sports","war","oa","web","food","meat","agri"] as const;
const labels=["七福神","翠風の開拓団","メディコス","天下開拓陣","縁ノ刃 直販隊","星詠みの魔法宮","おいしい食堂","とことん871","アグリの冒険"];
const gods=["恵比寿","大黒天","毘沙門天","弁財天","福禄寿","寿老人","布袋"];
const canvas=document.querySelector("canvas")!;
const scene=new T.Scene(), camera=new T.PerspectiveCamera(34,1,.1,550);
const renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:true});
renderer.setPixelRatio(Math.min(devicePixelRatio,1.65));
const key=new T.DirectionalLight(0xffedd1,2.25);
key.position.set(-6,12,9);
const rim=new T.DirectionalLight(0x80bbff,2.5);
rim.position.set(4,5,-6);
scene.add(key,rim,new T.HemisphereLight(0xfff7ff,0xe7cbbb,1.65));
const ship=new T.Group();
scene.add(ship);
const cloth=new T.MeshStandardMaterial({vertexColors:true});
const brass=new T.MeshStandardMaterial({color:0xffb531,metalness:.38,roughness:.37});
const relief=new T.MeshStandardMaterial({vertexColors:true,metalness:.29,roughness:.45});
const wood=new T.MeshStandardMaterial({color:0x812f18});
const navy=new T.MeshStandardMaterial({color:0x0b1a38});
const red=new T.MeshStandardMaterial({color:0xc10b1c,side:T.DoubleSide});
function mesh(g:T.BufferGeometry,m:T.Material,x:number,y:number,z:number){
 const a=new T.Mesh(g,m);a.position.set(x,y,z);ship.add(a);return a;
}
function beam(m:T.Material,x:number,y:number,z:number,w:number,h:number,d:number){
 return mesh(new T.BoxGeometry(w,h,d),m,x,y,z);
}
const ring=(x:number,y:number,z:number,r:number)=>mesh(new T.TorusGeometry(r,.058,8,48),brass,x,y,z);
const flag=document.createElement("canvas");
flag.width=384;flag.height=220;
const ctx=flag.getContext("2d")!;
ctx.fillStyle="#090913";ctx.fillRect(0,0,384,220);
ctx.font="bold 154px Arial";ctx.textAlign="center";ctx.fillStyle="white";ctx.fillText("mb",192,160);
const emblem=new T.CanvasTexture(flag);emblem.colorSpace=T.SRGBColorSpace;
const black=new T.MeshBasicMaterial({map:emblem,side:T.DoubleSide});
const flags:T.Mesh[]=[];
const sails:T.Mesh[]=[];
const seams=new T.MeshStandardMaterial({color:0xe99a37,side:T.DoubleSide});
const canvasRed=new T.MeshStandardMaterial({color:0x9c0716,side:T.DoubleSide});
for(const x of [-7,0,7]){
 const y=x===0?14.25:12.8;
 beam(brass,x,y/2,-6,.18,y,.18);
 const f=mesh(new T.PlaneGeometry(3.15,1.75,24,4),black,x+1.58,y-.78,-5.9);
 flags.push(f);
 const sail=new T.PlaneGeometry(6.71,7,20,16);
 const pos=sail.attributes.position;
 for(let j=0;j<pos.count;j++)pos.setZ(j,.84*Math.cos(pos.getX(j)*.46)*Math.cos(pos.getY(j)*.44));
 sail.computeVertexNormals();
 sail.clearGroups();
 for(let row=0;row<16;row++) {
   sail.addGroup(row*120,6,1);
   sail.addGroup(row*120+6,108,row===0||row===15?1:row%4===3?2:0);
   sail.addGroup(row*120+114,6,1);
 }
 const panel=new T.Mesh(sail,[red,seams,canvasRed]);
 panel.position.set(x,y-5.59,-5.8);
 ship.add(panel);
 sails.push(panel);
 for(const offset of [-2.04,-5.55,-9.06])beam(brass,x,y+offset,-5.75,6.92,.113,.12);
 ring(x,y-4.09,-4.36,1.31);
 for(let k=0;k<8;k++){
   const a=k*Math.PI/4;
   mesh(new T.ConeGeometry(.208,k%2?1.02:1.72,5),brass,x-.72*Math.sin(a),y-4.09+.72*Math.cos(a),-4.25).rotation.z=a;
 }
}
for(let row=0;row<4;row++){
 beam(wood,0,row*1.36/2-.25,2-row*2.1,20.1,row*1.36+.5,2.12);
 beam(brass,0,row*1.36-.05,3.07-row*2.1,20.2,.095,.13);
}
// The prow narrows at the keel and rises beyond the rail.
function trimLine(points:number[][],radius:number,material:T.Material){
 const curve=new T.CatmullRomCurve3(points.map(([x,y,z])=>new T.Vector3(x,y,z)));
 mesh(new T.TubeGeometry(curve,18,radius,6,false),material,0,0,0);
}
const rope=new T.MeshStandardMaterial({color:0x452717});
const glow=new T.MeshBasicMaterial({color:0xffde80});
for(const sign of [-1,1]){
 const edge=(a:number,b:number)=>[
   -9.1-6.15*a+(1-b)*(1.2+4.1*a),
   -4.65+b*(4.86+3.52*a*a),
   -1.05+sign*(4.36+.5*Math.sin(a*Math.PI))*(1-a*a)*(.85+.15*b)
 ];
 const curve=(b:number)=>Array.from({length:13},(_,i)=>edge(i/12,b));
 for(let j=0;j<8;j++){
   const strip=new T.BufferGeometry();
   const pts:number[]=[];
   for(let i=0;i<12;i++){
     const a=i/12,c=(i+1)/12,b=j/8,d=(j+1)/8;
     for(const v of [edge(a,b),edge(a,d),edge(c,b),edge(c,b),edge(a,d),edge(c,d)])pts.push(...v);
   }
   strip.setAttribute("position",new T.Float32BufferAttribute(pts,3));
   strip.computeVertexNormals();
   mesh(strip,j===7?wood:navy,0,0,0);
   trimLine(curve(j/8),j%3===0?.067:.029,j%3===0?brass:wood);
 }
 trimLine(curve(1),.155,brass);
 trimLine([edge(1,0),edge(1,.5),edge(1,1)],.17,brass);
 for(let j=0;j<=6;j++){
   const [x,y,z]=edge(j/6,1);
   beam(brass,x,y+.31,z,.074,.62,.074);
 }
 trimLine(curve(1).map(([x,y,z])=>[x,y+.63,z]),.066,brass);
}
navy.side=wood.side=T.DoubleSide;
trimLine([[-10,.72,-1],[-13,2.91,-1],[-17.25,5.3,-1]],.107,brass);
mesh(new T.SphereGeometry(.22),brass,-17.25,5.3,-1);
for(const z of [-4.8,2.64]){
 for(const x of [-7,0,7]){
   const side=x>0?1:-1;
   const peak=x===0?13.96:12.62;
   const anchor=side*10.2;
   trimLine([[x,peak,-6],[(x+anchor)/2,peak*.52,(z-6)/2],[anchor,1.24,z]],.024,rope);
 }
 trimLine([[-17.2,5.3,-1],[-12.38,8.1,(z-6)/2],[-7,12.62,-6]],.034,rope);
}
for(const x of [-7,0]){
 const top=x===0?14.2:12.74;
 trimLine([[x,top,-6],[x+3.5,12.19,-6],[x+7,x===0?12.74:14.2,-6]],.032,rope);
}
// Stepped quarterdeck, gilded windows and two stern lanterns.
for(let j=0;j<2;j++){
 const y=1.33+j*1.78;
 beam(wood,10.49,y,-1.61,2.7,1.91,6.9);
 beam(brass,10.49,y+.84,-1.61,3.18,.19,7.38);
 beam(navy,10.49,y+.64,-1.61,3,.21,7.14);
 for(let n=0;n<3;n++){
   beam(brass,9.79+n*.76,y-.09,1.87,.58,1.04,.09);
   beam(glow,9.79+n*.76,y-.09,1.94,.391,.79,.09);
   beam(wood,9.79+n*.76,y-.09,2,.055,.81,.04);
 }
}
for(const z of [-4.45,1.62]){
 beam(brass,11.52,4.42,z,.13,1.25,.13);
 mesh(new T.CylinderGeometry(.285,.235,.75,8),glow,11.52,5.19,z);
 mesh(new T.ConeGeometry(.42,.62,8),brass,11.52,5.86,z);
 mesh(new T.SphereGeometry(.096),brass,11.52,6.24,z);
}
const hull=new T.Shape();
hull.moveTo(-9.25,.25);hull.quadraticCurveTo(-9.15,-3.45,-7.7,-4.6);
hull.lineTo(7.7,-4.6);hull.quadraticCurveTo(10,-3.95,12,1.5);
hull.lineTo(10,.25);hull.lineTo(-9.25,.25);hull.closePath();
mesh(new T.ExtrudeGeometry(hull,{depth:8.45,bevelThickness:.11,bevelSize:.15}),navy,0,0,-5.26);
for(const y of [.34,-.07,-3.55,-3.91])beam(brass,0,y,3.37,y>-.5?19.1:16.6,.125,.14);
for(const s of [1]){
 for(let n=0;n<3;n++)beam(brass,s*(10.18-.37*n),-1,3.36,.19,6.13-.36*n,.15).rotation.z=-s*.56;
 for(let n=0;n<6;n++)ring(s*(9.16+n*.41),-1.98+n*.64,3.48,.32);
 mesh(new T.SphereGeometry(.31),brass,s*11.72,1.59,3.28);
}
// Carved gunwales and a wave pattern under the seven medallions.
for(let i=-15;i<=15;i++){
 const x=i*.55;
 mesh(new T.OctahedronGeometry(.115),brass,x,-3.72,3.48).scale.x=1.88;
}
for(let i=-9;i<=9;i++){
 beam(brass,i,.456,3.31,.068,.29,.084);
 mesh(new T.SphereGeometry(.084,8,6),brass,i,.624,3.31);
}
beam(brass,0,.54,3.31,20.44,.067,.1);
const updateSea=openSea(scene);
const feathers=new T.MeshBasicMaterial({color:0x31344d,side:T.DoubleSide});
const flock=Array.from({length:5},()=>{
 const bird=new T.Group();
 for(const side of [-1,1]){
   const wing=new T.BufferGeometry();
   wing.setAttribute("position",new T.Float32BufferAttribute([0,0,0,side*.36,.11,.11,side*.84,.012,.22,0,0,0,side*.39,.011,-.08,side*.36,.11,.11],3));
   bird.add(new T.Mesh(wing,feathers));
 }
 scene.add(bird);
 return bird;
});
const crew=worlds.map((world,k)=>Array.from({length:k?6:7},(_,i)=>{
 const p=medicosPlayer(i,cloth,world);
 const row=Math.floor((k-1)/2);
 const x=k?((k-1)%2*6+i-5.5)*1.61:(i-3)*2.58;
 const y=k?row*1.36+.14:-3.17;
 const z=k?2-row*2.1:3.57;
 p.root.position.set(x,y,z);
 if(!k){
   // Gilded reliefs are fixed to the prow, independent of the crew animation.
   ring(x,-1.78,3.53,1.234);
   mesh(new T.CylinderGeometry(1.17,1.17,.095,48),red,x,-1.78,3.39).rotation.x=Math.PI/2;
   p.root.scale.set(1.04,1.04,.52);
   p.root.traverse(m=>{
     if(!(m instanceof T.Mesh))return;
     const colors=m.geometry.attributes.color;
     for(let j=0;j<colors.count;j++){
       const v=colors.getX(j)*.67+colors.getY(j)*.29+colors.getZ(j)*.04;
       const c=new T.Color(v<.013?0x42220c:v<.09?0x9a510e:v<.5?0xe2951e:v<.85?0xffca4c:0xffe69a);
       colors.setXYZ(j,c.r,c.g,c.b);
     }
     m.material=relief;
   });
   p.arms[1].rotation.z=.24;
   p.arms[0].rotation.z=-.31;
 }else{
   p.arms[0].rotation.z=-.17;
   p.arms[1].rotation.z=.19;
   p.arms[1].rotation.x=world==="sports"&&i===1?-.75:-.23;
   p.legs[0].rotation.z=-.08;p.legs[1].rotation.z=.08;
 }
 ship.add(p.root);
 return p;
}));
// The wake travels astern while the camera tracks the hull.
const foam=new Float32Array(1200*3);
const spray=new T.BufferGeometry();
spray.setAttribute("position",new T.BufferAttribute(foam,3));
const drops=new T.Points(spray,new T.PointsMaterial({color:0xd5f9ff,size:.092,transparent:true,opacity:.83}));
drops.frustumCulled=false;
scene.add(drops);
const caption=document.getElementById("caption")!;
const skip=document.getElementById("skip")!;
const portal=document.querySelector<HTMLAnchorElement>("#portal")!;
if(location.protocol==="file:")portal.href="../../../animations/agri/index.html#agri-room";
if(parent!==window)portal.hidden=true;
let playing=false;
function finish(){
 playing=false;
 skip.hidden=true;
 caption.style.opacity="0";
}
const nav=document.querySelector("nav")!,roster=document.querySelector("#roster")!;
let current=-1,selected=-1,angle=0;
const center=new T.Vector3(),aim=new T.Vector3(0,4,0);
let distance=40;
function choose(k:number,i=-1){
 finish();current=k;selected=i;angle=0;
 nav.querySelectorAll("button").forEach((b,j)=>b.classList.toggle("active",j===k+1));
 roster.replaceChildren();
 crew.forEach((team,n)=>team.forEach((p,j)=>{p.root.visible=k<0||k===n&&(i<0||j===i)||k===0&&n>0||k>0&&n===0}));
 if(k<0){center.set(-1.7,4.3,0);return}
 const team=crew[k];
 center.copy(team[i<0?0:i].root.position);
 if(i<0)center.x=(center.x+team[team.length-1].root.position.x)/2;
 center.y+=1.28;
 team.forEach((_,j)=>{
   const b=document.createElement("button");
   b.textContent=k===0?gods[j]:CAST[worlds[k]]?.[STAFF[j].id]?.name??STAFF[j].name;
   b.classList.toggle("active",i===j);
   b.onclick=()=>choose(k,i===j?-1:j);
   roster.append(b);
 });
}
["全景",...labels].forEach((label,j)=>{
 const b=document.createElement("button");b.textContent=label;b.onclick=()=>choose(j-1);nav.append(b);
});
choose(-1);
canvas.onpointerdown=e=>{finish();canvas.setPointerCapture(e.pointerId)};
canvas.onpointermove=e=>{if(canvas.hasPointerCapture(e.pointerId))angle=Math.max(-.48,Math.min(.48,angle+e.movementX*.006))};
const reduced=matchMedia("(prefers-reduced-motion: reduce)").matches;
let visible=true,start=0,last=0;
new IntersectionObserver(([e])=>{visible=e.isIntersecting}).observe(canvas);
new ResizeObserver(()=>{
 const w=canvas.clientWidth,h=canvas.clientHeight;
 camera.aspect=w/h;camera.updateProjectionMatrix();renderer.setSize(w,h,false);
}).observe(canvas);

function depart(){
 choose(-1);
 start=0;
 playing=!reduced;
 skip.hidden=!playing;
}
document.getElementById("depart")!.onclick=depart;
skip.onclick=()=>choose(-1);
window.addEventListener("message",e=>{if(e.source===parent&&e.data==="depart")depart()});
depart();
const smooth=(x:number)=>{const a=T.MathUtils.clamp(x,0,1);return a*a*(3-2*a)};
// A low pass along the seven reliefs, a crane above the rail, then a wide reveal.
function voyage(t:number,wide:number){
 const pan=smooth(t/3.3),rise=smooth((t-2.25)/2.2),pull=smooth((t-4.25)/4.1);
 const aspect=Math.min(1,camera.aspect/1.3);
 const focus=new T.Vector3(
   (-5.7+11.4*pan)*(1-rise)+4.7*rise*(1-pull)-1.7*pull,
   -1.72+4.22*rise+1.8*pull,
   3.68-2.1*rise-1.58*pull);
 const yaw=.38-.68*pan-.16*rise+.03*pull;
 const radius=T.MathUtils.lerp((6.1+5.3*rise)/aspect,wide,pull);
 const elevation=.035+rise*.26-pull*.192;
 camera.position.set(Math.sin(yaw)*radius,elevation*radius,Math.cos(yaw)*radius).add(focus);
 camera.lookAt(focus);
 camera.rotateZ((.055-.12*pan)*(1-pull));
 caption.style.opacity=String(smooth((t-6.85)/.7)*(1-smooth((t-8.65)/.95)));
 caption.style.setProperty("--glow",(150-200*smooth((t-7.55)/1.34))+"%");
 caption.style.transform="scale("+(1+.13*(1-smooth((t-6.85)/.8)))+")";
 if(t>=9.65){finish();window.dispatchEvent(new Event("voyage:complete"));}
}

renderer.setAnimationLoop(ms=>{
 if(!visible||ms-last<32)return;
 last=ms;if(!start)start=ms;
 const t=reduced?0:(ms-start)*.001;
 const speed=playing?smooth((t-2)/2.6)*(1-smooth((t-7)/3)):0;
 for(let n=0;n<foam.length/3;n++){
   const u=(n*.618034+t*(.41+.11*Math.sin(n)))%1;
   const side=n%2?1:-1;
   foam[n*3]=-10.6+u*(7+speed*4)+Math.cos(n*42)*.52;
   foam[n*3+1]=-4.12+4*u*(1-u)*(.92+speed*1.25)*(.45+.55*Math.sin(89*n));
   foam[n*3+2]=-1.1+side*(4.32+u*2.7+Math.sin(n*29)*.49);
 }
 spray.attributes.position.needsUpdate=true;
 for(const sail of sails){
   const p=sail.geometry.attributes.position;
   for(let j=0;j<p.count;j++){
     const x=(j%21-10)*.3355,y=3.5-Math.floor(j/21)*.4375;
     const belly=Math.cos(y*.4488);
     p.setXYZ(j,x*(1-.091*belly)-.22*belly,y+.34*Math.cos(x*.466)*Math.pow((3.5-y)/7,5),
       (.95+.41*speed+.13*Math.sin(t*3+x))*Math.cos(x*.46)*belly+.048*Math.sin(6*x+t*2)*belly);
   }
   p.needsUpdate=true;
   sail.geometry.computeVertexNormals();
 }
 updateSea(t);
 ship.position.y=(.17+.11*speed)*Math.sin(t*1.65);
 ship.rotation.z=(.023+.015*speed)*Math.sin(t*1.98);
 ship.rotation.x=-.022*speed;
 flock.forEach((bird,i)=>{
   bird.position.set(16-((t*2.3+i*1.61)%58),12+i*.74+.41*Math.sin(t*1.3+i),-15-i*.8);
   bird.children.forEach((wing,j)=>{wing.rotation.z=(j?1:-1)*(.28+.46*Math.sin(t*4.1+i));});
 });
 for(const f of flags){
   const p=f.geometry.attributes.position;
   for(let j=0;j<p.count;j++)p.setZ(j,(p.getX(j)+1.58)*.106*Math.sin(3*p.getX(j)-t*4));
   p.needsUpdate=true;
 }
 crew.forEach((team,k)=>{if(k)team.forEach((p,i)=>{
   if(!p.root.visible)return;
   const a=t*1.7+i+k;
   p.head.rotation.y=.16*Math.sin(a);
   p.eyes.scale.y=Math.sin(.73*a)>.997?.25:1;
   p.body.position.y=.016*Math.sin(2*a);
   p.arms[0].rotation.z=-.21-.075*Math.cos(a)-speed*(i%2?1.9:.68)*(1+.13*Math.sin(4*a));
 })});
 const w=selected>=0?2.95:current<0?36.5:current===0?19:10.3;
 const h=selected>=0?3.57:current<0?24.6:4.15;
 const desired=Math.max(w/camera.aspect,h)*1.69;
 const ease=reduced?1:.148;
 distance+=(desired-distance)*ease;
 aim.lerp(center,ease);
 const turn=angle+(current<0&&!reduced?-.43+.049*Math.sin(t*.46):0);
 camera.position.copy(aim).add(new T.Vector3(Math.sin(turn),current<0?.103:.035,Math.cos(turn)).multiplyScalar(distance));
 camera.lookAt(aim);
 if(playing)voyage(t,desired);
 renderer.render(scene,camera);
});
