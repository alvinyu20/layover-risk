// Reads an adsb.lol globe_history tar on stdin and prints one line per airline takeoff or landing:
//   kind(D/A) callsign hex epoch lat lon alt_ft on_ground_seen
// D = first airborne point of a leg, A = last airborne point. Only airline callsigns are kept.
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>
#include <zlib.h>
struct P{double t,lat,lon;int alt;bool gnd,air;};
static bool gunz(const std::vector<unsigned char>&in,std::string&out){
  z_stream z{};if(inflateInit2(&z,47)!=Z_OK)return false;
  z.next_in=(Bytef*)in.data();z.avail_in=in.size();if(out.size()<1<<22)out.resize(1<<22);size_t n=0;int r;
  do{if(n==out.size())out.resize(out.size()*2);z.next_out=(Bytef*)&out[n];z.avail_out=out.size()-n;r=inflate(&z,Z_NO_FLUSH);n=out.size()-z.avail_out;}while(r==Z_OK);
  inflateEnd(&z);if(r!=Z_STREAM_END)return false;if(n+1>out.size())out.resize(n+1);out[n]=0;return true;}
// airline callsign: 3 letters, a digit, then up to 4 letters or digits (BAW49, BAW48L, UAE2TC)
static bool airline(const char*s,int n){if(n<4||n>8)return false;for(int i=0;i<3;i++)if(s[i]<'A'||s[i]>'Z')return false;if(s[3]<'0'||s[3]>'9')return false;
  for(int i=4;i<n;i++)if(!((s[i]>='0'&&s[i]<='9')||(s[i]>='A'&&s[i]<='Z')))return false;return true;}
struct Leg{P a,b;bool ga=false,gb=false;int n=0,top=-9999;std::string cs;};
static void emit(const Leg&l,const char*hex,double ts){
  if(l.n<8||l.cs.empty()||!airline(l.cs.c_str(),l.cs.size())||l.top<3000)return;
  printf("D %s %s %.0f %.4f %.4f %d %d\n",l.cs.c_str(),hex,ts+l.a.t,l.a.lat,l.a.lon,l.a.alt,l.ga);
  printf("A %s %s %.0f %.4f %.4f %d %d\n",l.cs.c_str(),hex,ts+l.b.t,l.b.lat,l.b.lon,l.b.alt,l.gb);}
static void parse(const char*s){
  const char*h=strstr(s,"\"icao\":\"");if(!h)return;h+=8;char hex[8]={0};for(int i=0;i<7&&h[i]&&h[i]!='"';i++)hex[i]=h[i];
  const char*q=strstr(s,"\"timestamp\":");if(!q)return;double ts=atof(q+12);
  const char*p=strstr(s,"\"trace\":");if(!p)return;p=strchr(p,'[');if(!p)return;p++;
  Leg L;bool open=false,lastg=false;P pr{};bool have=false;
  while(*p){while(*p&&*p!='['&&*p!=']')p++;if(*p!='[')break;p++;
    P c{};char*e;c.t=strtod(p,&e);p=e+1;c.lat=strtod(p,&e);p=e+1;c.lon=strtod(p,&e);p=e+1;c.gnd=c.air=false;
    while(*p==' ')p++;if(*p=='"'){c.gnd=true;}else if(*p!='n'){c.alt=(int)strtod(p,&e);c.air=true;}
    int d=1;const char*cs=nullptr;int cn=0;bool str=false;
    for(;*p;p++){if(*p=='"'){if(!str&&!strncmp(p,"\"flight\":\"",10)){cs=p+10;cn=0;while(cs[cn]&&cs[cn]!='"'&&cs[cn]!=' ')cn++;}str=!str;}
      else if(!str){if(*p=='['||*p=='{')d++;else if(*p==']'||*p=='}'){if(--d==0){p++;break;}}}}
    if(c.gnd){if(open){L.gb=true;emit(L,hex,ts);open=false;}lastg=true;pr=c;have=true;
      if(cs){L.cs.assign(cs,cn);}continue;}
    if(!c.air)continue;
    // aircraft lost low, reappearing low much later: it landed in between
    if(open&&have&&c.t-pr.t>600&&pr.alt<8000&&c.alt<8000){emit(L,hex,ts);open=false;lastg=false;}
    if(open&&cs&&!L.cs.empty()&&L.cs!=std::string(cs,cn)){ // callsign changed without a visible landing
      if(c.t-pr.t>1200){emit(L,hex,ts);open=false;lastg=false;}}
    if(!open){std::string keep=cs?std::string(cs,cn):std::string();L=Leg();L.a=c;L.ga=lastg&&have&&c.t-pr.t<300;L.cs=keep;open=true;lastg=false;}
    if(cs)L.cs.assign(cs,cn);
    L.b=c;L.n++;if(c.alt>L.top)L.top=c.alt;pr=c;have=true;}
  if(open)emit(L,hex,ts);}
int main(){
  unsigned char h[512];std::vector<unsigned char>b;std::string o;long files=0;
  while(fread(h,1,512,stdin)==512){if(!h[0])continue;size_t sz=0;
    if(h[124]&0x80){for(int i=125;i<136;i++)sz=sz<<8|h[i];}else sz=strtoull((char*)h+124,nullptr,8);
    size_t pad=(sz+511)/512*512;bool want=strstr((char*)h,"trace_full_")&&(h[156]=='0'||!h[156]);
    if(want){b.resize(pad);if(fread(b.data(),1,pad,stdin)!=pad)break;b.resize(sz);if(gunz(b,o)){parse(o.c_str());files++;}}
    else{static unsigned char s[1<<16];while(pad){size_t k=fread(s,1,pad<sizeof s?pad:sizeof s,stdin);if(!k)break;pad-=k;}}}
  fprintf(stderr,"%ld traces\n",files);}
