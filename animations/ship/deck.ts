import * as T from "three";
import {medicosPlayer} from "../../src/components/medicosPlayer";
import {CAST} from "../../src/lib/cast";
import {STAFF} from "../../src/lib/staff";

const worlds=["gods","agency","sports","war","oa","web","food","meat","agri"] as const;
const labels=["七福神","翠風の開拓団","メディコス","天下開拓陣","縁ノ刃 直販隊","星詠みの魔法宮","おいしい食堂","とことん871","アグリの冒険"];
const gods=["恵比寿","大黒天","毘沙門天","弁財天","福禄寿","寿老人","布袋"];
const canvas=document.querySelector("canvas")!;
const scene=new T.Scene(), camera=new T.PerspectiveCamera(34,1,.1,150);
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
for(const x of [-7,0,7]){
 const y=x===0?14.25:12.8;
 beam(brass,x,y/2,-6,.18,y,.18);
 const f=mesh(new T.PlaneGeometry(3.15,1.75,24,4),black,x+1.58,y-.78,-5.9);
 flags.push(f);
 const sail=new T.PlaneGeometry(6.71,7,20,16);
 const pos=sail.attributes.position;
 for(let j=0;j<pos.count;j++)pos.setZ(j,.84*Math.cos(pos.getX(j)*.46)*Math.cos(pos.getY(j)*.44));
 sail.computeVertexNormals();
 sails.push(mesh(sail,red,x,y-5.59,-5.8));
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
const hull=new T.Shape();
hull.moveTo(-12,1.5);hull.quadraticCurveTo(-10,-3.95,-7.7,-3.95);
hull.lineTo(7.7,-3.95);hull.quadraticCurveTo(10,-3.95,12,1.5);
hull.lineTo(10,.25);hull.lineTo(-10,.25);hull.closePath();
mesh(new T.ExtrudeGeometry(hull,{depth:8.45,bevelThickness:.11,bevelSize:.15}),navy,0,0,-5.26);
for(const y of [.34,-.07,-3.55,-3.91])beam(brass,0,y,3.37,y>-.5?20.9:16.6,.125,.14);
for(const s of [-1,1]){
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
const ocean=new T.PlaneGeometry(180,100,132,74);
ocean.rotateX(-Math.PI/2);
const sea=mesh(ocean,new T.MeshStandardMaterial({color:0x074684,flatShading:true,roughness:.56}),0,-4.16,0);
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
 if(k<0){center.set(0,4.3,0);return}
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
   (-5.7+11.4*pan)*(1-rise)+4.7*rise*(1-pull),
   -1.72+4.22*rise+1.8*pull,
   3.68-2.1*rise-1.58*pull);
 const yaw=.38-.68*pan-.16*rise+.46*pull;
 const radius=T.MathUtils.lerp((6.1+5.3*rise)/aspect,wide,pull);
 const elevation=.035+rise*.26-pull*.118;
 camera.position.set(Math.sin(yaw)*radius,elevation*radius,Math.cos(yaw)*radius).add(focus);
 camera.lookAt(focus);
 camera.rotateZ((.055-.12*pan)*(1-pull));
 caption.style.opacity=String(smooth((t-6.4)/.7)*(1-smooth((t-8.65)/.95)));
 caption.style.transform="scale("+(1+.32*(1-smooth((t-6.4)/.8)))+")";
 if(t>=9.65)finish();
}

renderer.setAnimationLoop(ms=>{
 if(!visible||ms-last<32)return;
 last=ms;if(!start)start=ms;
 const t=reduced?0:(ms-start)*.001;
 const speed=playing?smooth((t-2)/2.6)*(1-smooth((t-7)/3)):0;
 for(let n=0;n<foam.length/3;n++){
   const u=(n*.618034+t*(.41+.11*Math.sin(n)))%1;
   const side=n%2?1:-1;
   foam[n*3]=side*(8.2+u*(2.4+speed*2.8)+Math.cos(n*42)*.46);
   foam[n*3+1]=-4.12+4*u*(1-u)*(.22+speed*1.4)*(.45+.55*Math.sin(89*n));
   foam[n*3+2]=3.68-u*(5+speed*4)+Math.sin(n*29)*.54;
 }
 spray.attributes.position.needsUpdate=true;
 for(const sail of sails){
   const p=sail.geometry.attributes.position;
   for(let j=0;j<p.count;j++){
     const x=p.getX(j),y=p.getY(j);
     p.setZ(j,(.74+.63*speed+.09*Math.sin(t*3+x)) * Math.cos(x*.46)*Math.cos(y*.44));
   }
   p.needsUpdate=true;
   sail.geometry.computeVertexNormals();
 }
 const water=sea.geometry.attributes.position;
 for(let j=0;j<water.count;j++){
   const x=water.getX(j),z=water.getZ(j);
   water.setY(j,.168*Math.sin(x*.85+t*1.3+z)+.085*Math.cos(z*2-t*1.7-x*.32));
 }
 water.needsUpdate=true;
 ship.position.y=(.067+.14*speed)*Math.sin(t*1.65);
 ship.rotation.z=(.006+.021*speed)*Math.sin(t*1.98);
 ship.rotation.x=-.022*speed;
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
 const w=selected>=0?2.95:current<0?25:current===0?19:10.3;
 const h=selected>=0?3.57:current<0?19.8:4.15;
 const desired=Math.max(w/camera.aspect,h)*1.69;
 const ease=reduced?1:.148;
 distance+=(desired-distance)*ease;
 aim.lerp(center,ease);
 const turn=angle+(current<0&&!reduced?.22*Math.exp(-t*.7)+.035*Math.sin(t*.63):0);
 camera.position.copy(aim).add(new T.Vector3(Math.sin(turn),current<0?.177:.035,Math.cos(turn)).multiplyScalar(distance));
 camera.lookAt(aim);
 if(playing)voyage(t,desired);
 renderer.render(scene,camera);
});
