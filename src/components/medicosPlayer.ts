import { appearance, type Costume } from "./shipCostumes";
import * as T from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

// Jersey order follows STAFF and public/party/sports_*.webp.
const kit = [
  { hair:0x101a31, sheen:0x284679, iris:0x007bec, sweep:-1 },
  { hair:0x151633, sheen:0x393c72, iris:0x4467ce, sweep:1 },
  { hair:0xb6c4e5, sheen:0xf2f7ff, iris:0x506abd, sweep:-1 },
  { hair:0x482732, sheen:0x814840, iris:0x904536, sweep:1 },
  { hair:0x302c39, sheen:0x64576a, iris:0x366cb5, sweep:-1 },
  { hair:0x151324, sheen:0x352952, iris:0x6845c8, sweep:1 },
];
const digits = ["bc","abdeg","abcdg","bcfg","acdfg","acdefg"];

export function medicosPlayer(i: number, material: T.Material, world: Costume | "sports" = "sports") {
  const style=world==="sports"?null:appearance(world,i);
  const {hair,sheen,iris,sweep} = style ?? kit[i];
  const ink=0x090e20, blue=0x104bfc, ice=0x48cfff, white=0xf4fbff, skin=style?.pig?0xffadbb:0xffc59e;
  const keeper=!style&&i===5, captain=!style&&i===4;
  function joint(parent:T.Group|null,x=0,y=0,z=0) {
    const g=new T.Group();
    g.position.set(x,y,z);
    parent?.add(g);
    return g;
  }
  const root=joint(null), body=joint(root), head=joint(body,0,1.84), eyes=joint(head);
  const parts = new Map<T.Group,T.BufferGeometry[]>();
  // Bake the different colours into one mesh per moving joint.
  function piece(parent:T.Group, geo:T.BufferGeometry, tint:number, x:number,y:number,z:number,
    w:number,h:number,d:number,roll=0,pitch=0) {
    if(!geo.index) geo.setIndex(Array.from({length:geo.attributes.position.count},(_,n)=>n));
    geo.scale(w,h,d).rotateX(pitch).rotateZ(roll).translate(x,y,z);
    const color=new T.Color(tint);
    const rgb=new T.BufferAttribute(new Float32Array(geo.attributes.position.count*3),3);
    for(let k=0;k<rgb.count;k++) rgb.setXYZ(k,color.r,color.g,color.b);
    geo.setAttribute("color",rgb);
    if(!parts.has(parent)) parts.set(parent,[]);
    parts.get(parent)!.push(geo);
  }
  const orb=()=>new T.SphereGeometry(1,16,12);
  function lock(){
    const g=new T.SphereGeometry(1,9,9);
    const p=g.attributes.position;
    for(let k=0;k<p.count;k++){
      const y=p.getY(k), width=.72+.45*y;
      p.setXYZ(k,p.getX(k)*width+.22*y*y,y,p.getZ(k)*width);
    }
    g.computeVertexNormals();
    return g;
  }
  const box=()=>new T.BoxGeometry();
  const taper=(top:number)=>new T.CylinderGeometry(top,1,1,12);
  if(!style){
  piece(body,taper(1.27),ink,0,1.12,0,.257,.63,.176);
  piece(body,orb(),skin,0,1.46,0,.135,.18,.13);
  piece(body,taper(.86),ink,0,.789,0,.303,.225,.2);
  for(const s of [-1,1]){
    piece(body,box(),blue,s*.218,1.12,.138,.085,.58,.025,-s*.25);
    piece(body,box(),ice,s*.218,1.07,.153,.021,.29,.02,s*.59);
    piece(body,box(),blue,s*.086,1.379,.201,.205,.036,.026,s*.54);
    piece(body,box(),blue,s*.265,1.06,-.105,.065,.45,.066,-s*.18);
  }
  for(const side of [-1,1]){
    for(const part of digits[i]){
      const n="abcdefg".indexOf(part);
      const horizontal=[0,3,6].includes(n);
      const x=[0,1,1,0,-1,-1,0][n]*.067*side;
      const y=[2,1,-1,-2,-1,1,0][n]*.065;
      piece(body,box(),white,x,1.114+y,side*(.209+y*.08),horizontal?.15:.031,horizontal?.031:.144,.014,0,.08*side);
    }
  }
  }
  const legs=[-1,1].map(s=>{
    const leg=joint(root,s*.156,.815);
    piece(leg,taper(.94),ink,0,-.112,0,.15,.232,.173);
    piece(leg,taper(1),style?.coat??blue,0,-.222,0,.152,.029,.173);
    piece(leg,taper(1.17),keeper||style?ink:skin,0,-.313,0,.105,.18,.117);
    piece(leg,taper(1.29),ink,0,-.535,0,.084,.35,.093);
    piece(leg,taper(1),style?.coat??blue,0,-.394,0,.109,.052,.119);
    piece(leg,orb(),ink,0,-.718,.063,.12,.096,.196);
    piece(leg,orb(),style?0x713811:blue,0,-.769,.063,.123,.046,.198);
    piece(leg,box(),white,0,-.65,.142,.145,.021,.062);
    return leg;
  });
  const arms=[-1,1].map(s=>{
    const arm=joint(body,s*.327,1.345);
    piece(arm,taper(1.19),style?.coat??ink,0,-.089,0,.116,.254,.132);
    piece(arm,taper(1),captain&&s===1?0xffd611:style?0xffc123:blue,0,-.178,0,.13,captain&&s===1?.109:.044,.145);
    piece(arm,taper(1.2),style?.coat??(keeper?ink:skin),0,-.357,0,.078,.302,.085);
    piece(arm,taper(1),style?0xffc123:blue,0,-.494,0,.089,.043,.096);
    piece(arm,orb(),keeper?blue:skin,0,-.573,0,keeper?.128:.089,.119,.098);
    if(keeper) for(let j=-1;j<=1;j++) piece(arm,box(),white,j*.062,-.593,.089,.033,.127,.033);
    return arm;
  });
  const tool=joint(arms[1],.106,-.57,.116);
  if(!style&&i===1){
    piece(tool,box(),ink,0,0,.035,.46,.315,.05);
    piece(tool,box(),ice,0,0,.066,.405,.267,.012);
    for(let n=0;n<4;n++) piece(tool,box(),blue,n*.08-.12,n*.021-.046,.078,.04,.07+n*.042,.01);
  }
  if(!style?.bald)piece(head,orb(),hair,0,.26,.024,.463,.299,.402);
  piece(head,orb(),skin,0,0,0,.423,.429,.391);
  if(!style?.bald)piece(head,orb(),hair,0,.085,-.082,.461,.455,.411);
  for(const s of [-1,1]){
    piece(head,orb(),skin,s*.407,-.038,0,.061,.098,.075);
    const tilt=s*(captain?.12:.22);
    piece(eyes,orb(),white,s*.154,-.028,.359,.113,.065,.026,tilt);
    piece(eyes,orb(),iris,s*.144,-.026,.381,.054,.065,.017);
    piece(eyes,orb(),ink,s*.144,-.019,.394,.031,.048,.01);
    piece(eyes,orb(),white,s*.144-.014,.005,.406,.013,.015,.006);
    piece(eyes,orb(),ink,s*.16,.021,.383,.128,.018,.015,tilt);
    piece(head,orb(),hair,s*.153,.082,.363,.102,.019,.019,s*.32);
    if(!style?.bald)piece(head,orb(),hair,s*.388,.098,.142,.071,.234,.103,s*.12);
    if(style?style.long:i===1||i===2) for(let j=0;j<5;j++){
      piece(head,lock(),j===2?sheen:hair,s*(.22+j*.046),-.056,-.272+j*.052,.158,i===2?.66-j*.037:.394,.186,s*.18,.39);
    }
  }
  piece(head,orb(),0x6e3233,0,-.205,.344,captain||i===0?.091:.057,.012,.01,captain||i===0?.14:0);
  // Swept fringe and crown spikes, with shorter sides for the captain.
  if(!style?.bald)for(let j=-4;j<=4;j++){
    const edge=Math.abs(j)/4;
    piece(head,lock(),j%4===0?sheen:hair,j*.084,.259-edge*.05,.318-edge*edge*.16,.138,
      (captain?.156:.24)+.059*Math.sin(j*3+i),.135,sweep*(.48+j*.08),-.42);
    piece(head,lock(),j%3===0?sheen:hair,j*.09,.397-edge*edge*.16,.018,.137,
      (i===0?.33:.216)+.05*Math.cos(i+j*2),.222,Math.PI-j*.24+sweep*.51,-.27);
  }
  if(style && world!=="sports"){
    const {coat,pig,god,bald,long}=style;
    const gold=0xffbd34, red=0xd62630, jade=0x008760;
    const robe=god||["war","food","oa","web"].includes(world);
    const round=pig||i===4||god&&i===6;
    const width=round?.401:.313;
    const egg=(p:T.Group,c:number,x:number,y:number,z:number,w:number,h=w,d=w,r=0)=>
      piece(p,orb(),c,x,y,z,w,h,d,r);
    const bar=(p:T.Group,c:number,x:number,y:number,z:number,w:number,h:number,d:number,r=0)=>
      piece(p,box(),c,x,y,z,w,h,d,r);
    const band=(p:T.Group,c:number,y:number,w:number,h:number,d:number)=>
      piece(p,taper(1),c,0,y,0,w,h,d);
    egg(body,coat,0,1.07,0,width,.448,.256);
    piece(body,taper(.61),coat,0,robe?.797:.915,0,width+.062,robe?.86:.52,.262);
    band(body,gold,.912,width+.012,.092,.264);
    bar(body,ink,0,.916,.267,.146,.073,.027);
    for(const s of [-1,1]){
      bar(body,gold,.069*s,1.303,.207,.046,.31,.03,-s*.57);
      egg(body,gold,s*(width-.057),1.34,0,.146,.076,.194);
      if(!robe) bar(body,coat,s*.173,.78,0,.27,.267,.278);
      if(world==="agency"||world==="web"||world==="war"){
        piece(body,lock(),coat,s*.256,.96,-.225,.284,.638,.156,s*.214,.31);
        egg(body,gold,s*.132,1.34,.19,.044);
      }
      if((world==="web"&&i<2)||(world==="agri"&&i===1)||(world==="food"&&i===4)){
        piece(head,new T.TorusGeometry(.112,.012,6,18),ink,s*.157,-.026,.412,1,.78,1);
        bar(head,ink,0,-.017,.416,.095,.017,.016);
      }
      if(god&&i!==3&&i!==2)egg(head,hair,.077*s,-.155,.37,.1,.045,.039,-s*.3);
      if(pig)egg(head,skin,s*.35,.335,0,.135,.182,.113,s*.6);
    }
    if(pig){
      egg(head,0xff728f,0,-.117,.392,.172,.114,.072);
      for(const s of [-1,1]) egg(head,0x842541,s*.061,-.117,.46,.023,.045,.012);
    }
    if(bald&&!pig&&i!==6)egg(head,skin,0,.203,0,.386,god&&i===4?.547:.299,.353);
    if(long&&world==="food")egg(head,hair,.27,.345,-.214,.24);
    if(world==="agri"&&[2,5].includes(i)||world==="food"&&long){
      for(let j=0;j<6;j++)egg(head,j%2?red:gold,.368+.071*Math.cos(j),.236+.071*Math.sin(j),.246,.055);
      egg(head,gold,.421,-.155,.113,.035,.099,.035);
    }
    if(world==="meat"&&i===2){
      band(head,white,.416,.451,.226,.393);
      for(let j=-2;j<=2;j++)egg(head,white,j*.166,.563-j*j*.02,0,.194,.195,.346);
    }
    if(world==="meat"&&i===0)band(head,red,.238,.484,.105,.434);
    if(god){
      if(i<3){
        egg(head,i===0?ink:coat,0,.392,0,.495,i===0?.34:.224,.438);
        band(head,gold,.312,.499,.062,.444);
        if(i===2)for(const s of [-1,1])piece(head,new T.ConeGeometry(1,1,8),gold,s*.239,.589,.228,.104,.502,.107,-s*.55);
        egg(head,gold,0,.394,.431,.074);
      }
      if(i===3){
        egg(head,hair,0,.486,-.096,.245);
        for(let n=-1;n<=1;n++)egg(head,gold,n*.1,.459,.276,.059,.135,.056);
      }
      if(i===4||i===5)piece(head,lock(),white,0,-.388,.249,.225,.364,.155,0,-.24);
      if(i===5)band(head,ink,.411,.382,.29,.37);
      if(i===6||i===1)egg(body,0xffefcb,-.37,1.22,-.24,.331,.436,.296);
      if(i===6)egg(body,skin,0,1.08,.144,.296,.281,.216);
    }
    // Objects are local to the wrist so they follow each gesture.
    if(god&&i===0){
      egg(tool,0xff392a,-.16,0,.105,.289,.174,.119,.29);
      piece(tool,new T.ConeGeometry(1,1,6),red,.181,.089,.108,.177,.258,.082,1.85);
      egg(tool,ink,-.329,.01,.212,.026);
      bar(tool,0x75401a,.172,.44,0,.028,1.32,.026,-.28);
    }else if(god&&i===1){
      bar(tool,0x76381d,0,.109,0,.073,.598,.063);
      piece(tool,taper(1),gold,0,.423,0,.164,.448,.164,1.57);
      for(const s of [-1,1])piece(tool,taper(1),red,s*.17,.423,0,.172,.034,.172,1.57);
    }else if(god&&i===3){
      egg(tool,0xaa4b14,-.139,-.03,.083,.205,.246,.096);
      bar(tool,gold,.022,.301,.075,.087,.714,.068,-.43);
      for(let j=-1;j<=1;j++)bar(tool,white,j*.031-.08,.088,.183,.008,.51,.011,-.43);
    }else if(god&&i===6){
      egg(tool,gold,0,.111,.064,.221,.104,.115);
      egg(tool,gold,0,.193,.064,.139,.083,.091);
    }else if(god||world==="web"){
      bar(tool,0x713818,0,.162,0,.043,1.54,.045);
      if(god&&i===2)piece(tool,new T.ConeGeometry(1,1,6),gold,0,1.02,0,.118,.431,.109);
      else egg(tool,i===4?red:gold,0,.93,0,.108);
      if(world==="web")piece(tool,new T.OctahedronGeometry(),0x84e4ff,0,1.08,0,.122,.201,.122);
    }else if(world==="agri"){
      if(i===3)for(let j=0;j<6;j++){
        bar(tool,gold,j*.031,.22,0,.014,.608,.018,-j*.061);
        egg(tool,gold,j*.052,.56,0,.036,.139,.044,-j*.061);
      }else if(i===4){
        egg(tool,gold,0,.18,0,.108,.287,.106);
        egg(tool,jade,.071,.043,.06,.078,.199,.047,-.46);
      }else for(let j=0;j<9;j++)egg(tool,[0x916128,0x86c830,0xc71959,0,0,0x921157][i],j%3*.091-.094,.085*Math.floor(j/3),.069,.074);
    }else if(world==="war"||world==="oa"){
      bar(tool,ink,0,0,0,.056,.376,.057);
      bar(tool,gold,0,.163,0,.245,.045,.066);
      bar(tool,white,0,.568,0,.062,.786,.035);
    }else if(world==="food"||world==="meat"){
      egg(tool,ink,0,.039,.053,.193,.112,.196);
      egg(tool,0xffca81,0,.127,.054,.169,.068,.166);
    }else{
      bar(tool,0x672d20,0,.099,0,.35,.434,.084);
      bar(tool,gold,0,.099,.05,.272,.363,.016);
      bar(tool,0xffeacb,0,.099,.062,.236,.333,.01);
    }
  }

  for(const [parent,geos] of parts){
    parent.add(new T.Mesh(mergeGeometries(geos),material));
    geos.forEach(g=>g.dispose());
  }
  return {root,body,head,eyes,arms,legs,tool};
}
