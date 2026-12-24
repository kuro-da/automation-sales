export const palettes = {
  gods: [0x199980,0xbb1a27,0x393359,0xe63060,0x8051ba,0x3089ae,0xf98519],
  agency:[0x384633,0x29423c,0x575332,0x863132,0x644637,0x49583a],
  war:[0xd72a1c,0x2c6953,0xe4eaff,0x234aaf,0xe89019,0x64339e],
  oa:[0x215638,0x193854,0xf3f4fe,0xbd2121,0xf3ad23,0x542989],
  web:[0x442180,0x301569,0x4f34a5,0x7362b7,0x39246b,0x65429c],
  food:[0x162863,0xba202f,0xffedd7,0x961931,0x204586,0x57257d],
  meat:[0xab301f,0x02adba,0xfaf0e1,0x237965,0xf694a2,0xa4263f],
  agri:[0xd50e18,0x08773b,0xd71f6d,0xfff4d5,0x1043db,0x7e1ca5]
};
export type Costume = keyof typeof palettes;
export function appearance(world:Costume, i:number){
  const coat=palettes[world][i];
  const pig=world==="meat"&&i===4;
  const god=world==="gods";
  const bald=pig||(god&&i>=4)||(world==="agri"&&i===1);
  const long=({
    gods:[3],agency:[1,2,5],war:[1,2,5],oa:[0,1,2,3,5],
    web:[1,3],food:[1,2,3,5],meat:[1,3,5],agri:[2]
  })[world].includes(i);
  const hair=god&&i>=4||world==="agency"&&i===5?0xeae2df:
    world==="agri"&&i===3?0x924219:world==="meat"&&i===3?0x9d3e16:
    world==="agri"&&[2,5].includes(i)?0x321233:i%3===0?0x402321:0x211929;
  return {coat,pig,god,bald,long,hair,sheen:hair+0x101010,iris:0x653224,sweep:i%2?1:-1};
}
