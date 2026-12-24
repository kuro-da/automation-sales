import * as T from "three";

// Ship-relative coordinates: the bow points down the negative X axis.
export function openSea(scene:T.Scene) {
 const time={value:0};
 const skyCode=`
 uniform float clock;
 varying vec3 world;
 float hash(vec2 p) {
   vec3 q=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973));
   q+=dot(q,q.yzx+33.33);
   return fract((q.x+q.y)*q.z);
 }
 float noise(vec2 p) {
   vec2 u=fract(p),i=floor(p);
   u=u*u*(3.-2.*u);
   return mix(mix(hash(i),hash(i+vec2(1,0)),u.x),
              mix(hash(i+vec2(0,1)),hash(i+1.),u.x),u.y);
 }
 const vec3 sun=vec3(-.026,.081,-.996);
 vec3 sky(vec3 ray){
   float h=max(0.,ray.y);
   float a=length(ray-sun);
   vec3 c=mix(vec3(1.,.68,.396),vec3(.115,.417,.76),smoothstep(-.035,.18,h));
   c=mix(c,vec3(.009,.063,.24),smoothstep(.12,.48,h));
   vec2 p=ray.xz/(h+.055)*1.35+vec2(clock*.023,0.);
   float w=noise(p)+.47*noise(p*2.1)+.24*noise(p*4.4)+.12*noise(p*9.);
   c=mix(c,mix(vec3(.62,.63,.76),vec3(1.,.86,.64),smoothstep(1.,1.38,w)),
      smoothstep(.89,1.34,w)*smoothstep(.008,.085,h)*.87);
   c+=vec3(1.,.54,.15)*(.38*exp(-a*5.)+.9*exp(-a*22.));
   return mix(c,vec3(1.,1.,.826),1.-smoothstep(.029,.031,a));
 }
 `;
 const atmosphere=new T.ShaderMaterial({
   uniforms:{clock:time},side:T.BackSide,depthWrite:false,
   vertexShader:`varying vec3 world;void main(){world=position;gl_Position=projectionMatrix*vec4(mat3(viewMatrix)*position,1.);}`,
   fragmentShader:skyCode+`void main(){gl_FragColor=vec4(sky(normalize(world)),1.);
   #include <colorspace_fragment>
   }`
 });
 const dome=new T.Mesh(new T.SphereGeometry(490,40,20),atmosphere);
 dome.frustumCulled=false;
 scene.add(dome);
 const water=new T.ShaderMaterial({
   uniforms:{clock:time},side:T.DoubleSide,
   vertexShader:`uniform float clock;
   varying vec3 world;
   void main(){
     vec2 v=position.xy;
     vec2 p=v*(62.+360.*v*v);
     float fade=smoothstep(0.,10.,length(p)-6.);
     vec2 q=p+vec2(1.52*sin(.35*p.y+.21*p.x-clock*.52),1.12*cos(.41*p.x+.12*p.y-clock*.66));
     float h=.25*sin(q.x*.55-clock*2.+q.y*.36)+.145*sin(q.y*.91+q.x*.18-clock*1.3)+.087*cos(q.x*1.2-q.y*.6-clock*3.);
     h+=.155*sin(q.y*.53-clock+q.x*.12)+.036*sin(q.y*2.41+p.x*.93-clock*3.6);
     h*=1.-smoothstep(65.,186.,length(p));
     world=vec3(p.x,-4.02+h*(.45+fade),p.y);
     gl_Position=projectionMatrix*viewMatrix*vec4(world,1.);
   }`,
   fragmentShader:skyCode+`
   void main(){
     vec3 ray=normalize(world-cameraPosition);
     vec2 p=world.xz,uv=p-vec2(clock*3.4,0.);
     float dist=length(p);
     vec3 n=normalize(cross(dFdx(world),dFdy(world)));
     if(n.y<0.)n=-n;
     float f=noise(uv*vec2(1.3,3.7))+.5*noise(uv*vec2(3.6,8.))+.23*noise(uv*13.);
     n=normalize(n+vec3((f-.84)*.26,0.,(noise(uv*5.)-.5)*.24));
     vec3 r=reflect(ray,n);
     float fres=pow(1.-clamp(dot(-ray,n),0.,1.),3.);
     float glitter=pow(max(dot(r,sun),0.),130.);
     vec3 c=mix(vec3(.003,.038,.114),vec3(.008,.236,.345),smoothstep(-.35,.65,world.y+4.+n.z));
     c+=fres*vec3(.13,.29,.46)+glitter*vec3(1.5,1.04,.49);
     float run=p.x+9.;
     float edge=abs(p.y+1.1)-4.3-.22*run;
     float wake=exp(-abs(edge+(f-.8)*2.)*.84)*smoothstep(-3.,1.,run)*(1.-smoothstep(9.,40.,run));
     float bow=exp(-.35*abs(run)-.83*abs(abs(p.y+1.1)-4.2));
     float foam=smoothstep(.98,1.47,f+wake*.88+bow*.95);
     c=mix(c,vec3(.83,.979,1.),foam*min(1.,wake+bow+.12));
     c=mix(c,vec3(.73,.67,.55),smoothstep(67.,350.,dist));
     gl_FragColor=vec4(c,1.);
     #include <colorspace_fragment>
   }`
 });
 const waves=new T.Mesh(new T.PlaneGeometry(2,2,224,224),water);
 waves.frustumCulled=false;
 scene.add(waves);
 return (t:number)=>{time.value=t};
}
