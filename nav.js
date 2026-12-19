// Sled routing on the 25 m land grid: finds a quick way across fields, avoids water, towns, fences, crossing highways only at a right angle.
// Pure code (no page needed) so it can be tested. The page glue is in index.html.
const Nav=(function(){
const BIG=1e9,COST=[1.0,4,10,BIG,0.8,60,2.5,12],SPEED=[35,15,10,0,50,5,25,10]; // per class: cost per cell, km/h
function buildCost(prep,n,corners,cellM,nogo,SM,fields){
  const c=new Float32Array(n*n),cls=prep.cls;
  for(let i=0;i<n*n;i++)c[i]=COST[cls[i]]!==undefined?COST[cls[i]]:1;
  if(fields){const id=fields.id,ty=fields.type,bl=fields.blocked;
    for(let i=0;i<n*n;i++){const k=cls[i];if(k!==0&&k!==6)continue;const f=id[i];if(!f)continue;
      if(bl&&bl.has(f))c[i]=BIG;else if(ty[i]===1)c[i]*=3;}} // blocked (fenced) fields are off the map; pasture is probably fenced, so avoided
  else (nogo||[]).forEach(d=>{const p=SM.lonLatToPixel(corners,n,d.lng,d.lat),r=d.r/cellM,r2=r*r;
    for(let y=Math.max(0,Math.floor(p.y-r));y<=Math.min(n-1,Math.ceil(p.y+r));y++)for(let x=Math.max(0,Math.floor(p.x-r));x<=Math.min(n-1,Math.ceil(p.x+r));x++){
      if((x-p.x)**2+(y-p.y)**2>r2)continue;const k=y*n+x,k2=cls[k];if(k2===0||k2===1||k2===6)c[k]*=12;}});
  return c;
}
function snap(c,n,x,y){x=Math.round(x);y=Math.round(y);for(let r=0;r<=12;r++)for(let dy=-r;dy<=r;dy++)for(let dx=-r;dx<=r;dx++){
  if(Math.max(Math.abs(dx),Math.abs(dy))!==r)continue;const X=x+dx,Y=y+dy;if(X<0||Y<0||X>=n||Y>=n)continue;if(c[Y*n+X]<BIG)return [X,Y];}return null;}
function astar(c,n,sx,sy,gx,gy){
  const g=new Float32Array(n*n).fill(Infinity),from=new Int32Array(n*n).fill(-1),done=new Uint8Array(n*n);
  let hk=[],hv=[];
  const push=(k,v)=>{let i=hk.length;hk.push(k);hv.push(v);while(i>0){const p=(i-1)>>1;if(hk[p]<=hk[i])break;[hk[p],hk[i]]=[hk[i],hk[p]];[hv[p],hv[i]]=[hv[i],hv[p]];i=p;}};
  const pop=()=>{const v=hv[0],L=hk.length-1;hk[0]=hk[L];hv[0]=hv[L];hk.pop();hv.pop();let i=0;for(;;){let l=2*i+1,r=l+1,m=i;if(l<L&&hk[l]<hk[m])m=l;if(r<L&&hk[r]<hk[m])m=r;if(m===i)break;[hk[m],hk[i]]=[hk[i],hk[m]];[hv[m],hv[i]]=[hv[i],hv[m]];i=m;}return v;};
  const h=(x,y)=>{const dx=Math.abs(x-gx),dy=Math.abs(y-gy);return 0.8*(Math.max(dx,dy)+0.414*Math.min(dx,dy));};
  const s=sy*n+sx,goal=gy*n+gx;g[s]=0;push(h(sx,sy),s);
  while(hk.length){const k=pop();if(done[k])continue;done[k]=1;if(k===goal)break;
    const x=k%n,y=(k-x)/n;
    for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){if(!dx&&!dy)continue;const X=x+dx,Y=y+dy;if(X<0||Y<0||X>=n||Y>=n)continue;const j=Y*n+X;if(done[j]||c[j]>=BIG)continue;
      if(dx&&dy&&(c[y*n+X]>=10||c[Y*n+x]>=10))continue; // no squeezing diagonally past a fence, highway, water or town
      const ng=g[k]+c[j]*(dx&&dy?1.414:1);if(ng<g[j]){g[j]=ng;from[j]=k;push(ng+h(X,Y),j);}}}
  if(g[goal]===Infinity)return null;
  const path=[];for(let k=goal;k!==-1;k=from[k])path.push(k);return path.reverse();
}
// Display line only: pulls the stair-stepped grid path straight. A shortcut is used only when it never touches water or a fence, never
// touches a highway, and costs no more than the grid path it replaces (so it keeps the same choices about trees, town and fields).
function smoothPath(c,cls,n,path){
  const L=path.length,px=path.map(k=>k%n),py=path.map(k=>(k-k%n)/n);
  if(L<3)return px.map((x,i)=>[x,py[i]]);
  const cum=[0];for(let i=1;i<L;i++)cum.push(cum[i-1]+c[path[i]]*((px[i]!==px[i-1]&&py[i]!==py[i-1])?1.414:1));
  const ok=(i,j)=>{
    const dx=px[j]-px[i],dy=py[j]-py[i],len=Math.hypot(dx,dy),steps=Math.max(1,Math.ceil(len*2)),lim=(cum[j]-cum[i])*1.04+0.5;let sum=0;
    for(let s=1;s<=steps;s++){const t=s/steps,fx=px[i]+dx*t,fy=py[i]+dy*t,k=Math.round(fy)*n+Math.round(fx);
      if(cls[k]===7||c[k]>=BIG)return false;
      for(const ox of [-0.3,0.3])for(const oy of [-0.3,0.3]){const X=Math.round(fx+ox),Y=Math.round(fy+oy);if(X>=0&&Y>=0&&X<n&&Y<n&&c[Y*n+X]>=50)return false;} // do not graze water or a fence
      sum+=c[k]*len/steps;if(sum>lim)return false;}
    return true;};
  const out=[[px[0],py[0]]];let i=0;
  while(i<L-1){let j=L-1;while(j>i+1&&!ok(i,j))j--;out.push([px[j],py[j]]);i=j;}
  return out;
}
function dp(pts,a,b,tol,keep){ // Douglas-Peucker on pts[a..b] (metres)
  let mx=0,mi=-1;const [ax,ay]=pts[a],[bx,by]=pts[b],L=Math.hypot(bx-ax,by-ay)||1e-9;
  for(let i=a+1;i<b;i++){const d=Math.abs((bx-ax)*(ay-pts[i][1])-(ax-pts[i][0])*(by-ay))/L;if(d>mx){mx=d;mi=i;}}
  if(mx>tol){dp(pts,a,mi,tol,keep);keep.add(mi);dp(pts,mi,b,tol,keep);}
}
const brg=(a,b)=>(Math.atan2(b[0]-a[0],-(b[1]-a[1]))*180/Math.PI+360)%360; // metres, y down = south
function plan(prep,n,corners,cellM,from,to,nogo,SM,fields){
  const c=buildCost(prep,n,corners,cellM,nogo,SM,fields),a=SM.lonLatToPixel(corners,n,from.lng,from.lat),b=SM.lonLatToPixel(corners,n,to.lng,to.lat);
  if(!(a.x>=0&&a.y>=0&&a.x<n&&a.y<n&&b.x>=0&&b.y>=0&&b.x<n&&b.y<n))return {error:'outside'};
  const s=snap(c,n,a.x,a.y),t=snap(c,n,b.x,b.y);if(!s||!t)return {error:'blocked'};
  const path=astar(c,n,s[0],s[1],t[0],t[1]);if(!path)return {error:'none'};
  const cls=prep.cls,pts=path.map(k=>[(k%n)*cellM,Math.floor(k/n)*cellM]),cl=path.map(k=>cls[k]);
  const keep=new Set([0,path.length-1]);
  for(let i=1;i<path.length;i++)if((cl[i]===7)!==(cl[i-1]===7)){keep.add(i);keep.add(Math.max(0,i-1));} // break at highway edges
  // break where terrain flips between road and field for long stretches
  const forced=[...keep].sort((x,y)=>x-y);for(let i=0;i<forced.length-1;i++)dp(pts,forced[i],forced[i+1],cellM*1.4,keep);
  const idx=[...keep].sort((x,y)=>x-y),legs=[];let totalM=0,totalS=0;
  for(let i=0;i<idx.length-1;i++){const p=idx[i],q=idx[i+1];let len=0,cnt={};
    for(let k=p+1;k<=q;k++){const d=Math.hypot(pts[k][0]-pts[k-1][0],pts[k][1]-pts[k-1][1]);len+=d;const cc=cl[k];cnt[cc]=(cnt[cc]||0)+d;totalS+=d/(SPEED[cc]||20)*3.6;}
    const hwy=(cnt[7]||0)>0,road=(cnt[4]||0)>len*0.6,trees=(cnt[1]||0)>len*0.4,town=(cnt[2]||0)>len*0.4;
    legs.push({from:p,to:q,len,bearing:brg(pts[p],pts[q]),kind:hwy?'highway':road?'road':trees?'trees':town?'town':'field'});totalM+=len;}
  const ll=path.map(k=>SM.pixelToLonLat(corners,n,k%n,Math.floor(k/n))),draw=smoothPath(c,cls,n,path).map(p=>SM.pixelToLonLat(corners,n,p[0],p[1]));
  legs.forEach(l=>{l.toLL=ll[l.to];l.fromLL=ll[l.from];});
  return {path:ll,draw,cells:path,legs,totalM,totalMin:totalS/60,goal:ll[ll.length-1]};
}
const compass=b=>['north','north-east','east','south-east','south','south-west','west','north-west'][Math.round(b/45)%8];
const dist=m=>m<950?(Math.max(50,Math.round(m/50)*50)+' metres'):((m/1000).toFixed(1)+' kilometres');
const KIND={field:'across the open field',road:'along the road',trees:'through the trees',town:'through town, ride slowly',highway:'across the highway'};
function turnWord(prev,next){const d=((next-prev+540)%360)-180,a=Math.abs(d),s=d>0?'right':'left';
  if(a<20)return 'Continue straight';if(a<50)return 'Bear '+s;if(a<120)return 'Turn '+s;return 'Turn sharply '+s;}
function legText(leg,prev){
  if(leg.kind==='highway')return 'Caution. Highway ahead. Stop and check traffic both ways, then cross straight over.';
  return (prev==null?'Head '+compass(leg.bearing):turnWord(prev,leg.bearing))+', '+KIND[leg.kind]+' for '+dist(leg.len)+'.';
}
function segDist(p,a,b){const dx=b[0]-a[0],dy=b[1]-a[1],L=dx*dx+dy*dy||1e-9;let t=((p[0]-a[0])*dx+(p[1]-a[1])*dy)/L;t=Math.max(0,Math.min(1,t));return Math.hypot(p[0]-a[0]-t*dx,p[1]-a[1]-t*dy);}
return {plan,legText,turnWord,dist,compass,segDist,COST};
})();
if(typeof module!=='undefined')module.exports=Nav;
