"""Assemble the local Android activity and WebView media adapter."""
from pathlib import Path
from io import BytesIO
from zipfile import ZipFile, ZIP_DEFLATED
from dex import Code, assemble, proto
from manifest import manifest

def klass(name):return 'L'+name+';'
Main,Client=map(klass,['ie/roomtone/player/Main','ie/roomtone/player/Client'])
Activity,Context,Resolver,Uri,Cursor,Bundle,View=map(klass,['android/app/Activity','android/content/Context','android/content/ContentResolver','android/net/Uri','android/database/Cursor','android/os/Bundle','android/view/View'])
Web,Settings,Chrome,WClient,Request,Response=[klass('android/webkit/'+s) for s in 'WebView WebSettings WebChromeClient WebViewClient WebResourceRequest WebResourceResponse'.split()]
S,O,Arr,Map,Hash,Stream,Bytes,File,Channel,Long=map(klass,['java/lang/String','java/lang/Object','org/json/JSONArray','java/util/Map','java/util/HashMap','java/io/InputStream','java/io/ByteArrayInputStream','java/io/FileInputStream','java/nio/channels/FileChannel','java/lang/Long'])
V='V';I='I';Z='Z';J='J';SA='['+S
classes={Main:Activity,Client:WClient};methods={}
def method(owner,name,ret,*args):
 c=Code();methods[owner,name,proto(ret,args)]=c;return c
for cl,parent in classes.items():
 c=method(cl,'<init>',V);c.call('d',parent,'<init>',V,[],[15]);c.emit(14)
c=method(Main,'onCreate',V,Bundle)
call=c.call
call('p',Activity,'onCreate',V,[Bundle],[14,15])
c.new(0,Web);call('d',Web,'<init>',V,[Context],[0,14])
call('v',Activity,'setContentView',V,[View],[14,0])
call('v',Web,'getSettings',Settings,[],[0],1)
for setting,val in [('JavaScriptEnabled',1),('DomStorageEnabled',1),('MediaPlaybackRequiresUserGesture',0),('AllowFileAccess',0),('AllowContentAccess',0)]:
 c.const(2,val);call('v',Settings,'set'+setting,V,[Z],[1,2])
for t,base in [(Chrome,Chrome),(Client,WClient)]:
 c.new(1,t);call('d',t,'<init>',V,[],[1]);call('v',Web,'set'+base.split('/')[-1][:-1],V,[base],[0,1])
origin='https://roomtone.invalid/'
c.string(1,origin);c.string(2,Path('index.html').read_text(encoding='utf-8-sig'));c.string(3,'text/html');c.string(4,'UTF-8');c.const(5,0)
call('v',Web,'loadDataWithBaseURL',V,[S]*5,range(6))
c.emit(0x60,0);c.const(1,33);c.branch(0x34,16,'old')
c.string(2,'android.permission.READ_MEDIA_AUDIO');c.branch(0x29,0,'check')
c.label('old');c.string(2,'android.permission.READ_EXTERNAL_STORAGE')
c.label('check');call('v',Context,'checkSelfPermission',I,[S],[14,2],3);c.branch(0x38,3,'done')
c.const(1,1);c.emit(0x1023,('t',SA));c.const(3,0);c.emit(0x024d,0x0300)
call('v',Activity,'requestPermissions',V,[SA,I],[14,0,1])
c.label('done');c.emit(14)

# Intercept only our private origin. Content IDs always stay under MediaStore.Audio.
c=method(Client,'shouldInterceptRequest',Response,Web,Request);call=c.call
c.label('try')
call('i',Request,'getUrl',Uri,[],[15],6);call('v',Uri,'toString',S,[],[6],7)
call('v',Web,'getContext',Context,[],[14],0);call('v',Context,'getContentResolver',Resolver,[],[0],0)
c.string(1,'content://media/external/audio/media');call('s',Uri,'parse',Uri,[S],[1],1)
c.string(8,origin+'library');call('v',S,'equals',Z,[O],[7,8],9);c.branch(0x38,9,'track')
cols=['_id','title','artist','duration','date_added']
c.const(3,len(cols));c.emit(0x3223,('t',SA))
for i,name in enumerate(cols):
 c.const(3,i);c.string(4,name);c.emit(0x044d,0x0302)
for i in [3,4,5]:c.const(i,0)
call('v',Resolver,'query',Cursor,[Uri,SA,S,SA,S],range(6),0)
c.new(1,Arr);call('d',Arr,'<init>',V,[],[1])
c.label('next');call('i',Cursor,'moveToNext',Z,[],[0],2);c.branch(0x38,2,'end')
c.new(2,Arr);call('d',Arr,'<init>',V,[],[2])
for i in range(len(cols)):
 c.const(3,i);call('i',Cursor,'getString',S,[I],[0,3],4);call('v',Arr,'put',Arr,[O],[2,4])
call('v',Arr,'put',Arr,[O],[1,2]);c.branch(0x29,0,'next')
c.label('end');call('i',Cursor,'close',V,[],[0])
call('v',Arr,'toString',S,[],[1],1);c.string(2,'UTF-8');call('v',S,'getBytes','[B',[S],[1,2],3)
c.new(4,Bytes);call('d',Bytes,'<init>',V,['[B'],[4,3]);c.string(1,'application/json')
c.new(0,Response);call('d',Response,'<init>',V,[S,S,Stream],[0,1,2,4]);c.emit(0x11)

c.label('track');c.string(8,origin+'music/');call('v',S,'startsWith',Z,[S],[7,8],9);c.branch(0x38,9,'reject')
call('v',Uri,'getLastPathSegment',S,[],[6],7)
call('s',Long,'parseLong',J,[S],[7],8)
call('s',klass('android/content/ContentUris'),'withAppendedId',Uri,[Uri,J],[1,8,9],2)
call('v',Resolver,'getType',S,[Uri],[0,2],1)
call('v',Resolver,'openInputStream',Stream,[Uri],[0,2],6)
c.cast(6,File);call('v',File,'getChannel',Channel,[],[6],7);call('v',Channel,'size',J,[],[7],8)
c.new(5,Hash);call('d',Hash,'<init>',V,[],[5])
def header(k,r):
 c.string(12,k);call('v',Hash,'put',O,[O,O],[5,12,r])
c.string(11,'bytes');header('Accept-Ranges',11)
c.string(11,'no-store');header('Cache-Control',11)
c.const(3,200);c.string(4,'OK')
call('i',Request,'getRequestHeaders',Map,[],[15],10);c.string(11,'Range');call('i',Map,'get',O,[O],[10,11],11)
c.branch(0x39,11,'range');c.string(11,'range');call('i',Map,'get',O,[O],[10,11],11);c.branch(0x38,11,'length')
c.label('range');c.cast(11,S);c.string(12,'bytes=[0-9]+-.*');call('v',S,'matches',Z,[S],[11,12],12);c.branch(0x38,12,'length')
c.const(12,45);call('v',S,'indexOf',I,[I],[11,12],12);c.const(13,6);call('v',S,'substring',S,[I,I],[11,13,12],11)
call('s',Long,'parseLong',J,[S],[11],10)
call('v',Channel,'position',Channel,[J],[7,10,11])
c.const(3,206);c.string(4,'Partial Content')
c.string(0,'bytes ')
def concat(r):call('v',S,'concat',S,[S],[0,r],0)
call('s',Long,'toString',S,[J],[10,11],12);concat(12);c.string(12,'-');concat(12)
c.emit(0x0c16,1);c.emit(0x0c9c,0x0c08)
call('s',Long,'toString',S,[J],[12,13],12);concat(12);c.string(12,'/');concat(12)
call('s',Long,'toString',S,[J],[8,9],12);concat(12);header('Content-Range',0)
c.emit(0x089c,0x0a08)
c.label('length');call('s',Long,'toString',S,[J],[8,9],11);header('Content-Length',11)
c.new(0,Response);c.const(2,0)
call('d',Response,'<init>',V,[S,S,I,S,Map,Stream],range(7));c.emit(0x11)
c.label('reject');c.const(0,0);c.emit(0x11)
c.label('catch');c.emit(0x0d);c.const(0,0);c.emit(0x11)
c.tries.append(('try','reject','catch'))
if __name__=='__main__':
 from sign import sign
 b=BytesIO()
 with ZipFile(b,'w',ZIP_DEFLATED) as z:
  z.writestr('AndroidManifest.xml',manifest())
  z.writestr('classes.dex',assemble(classes,methods))
 Path('Roomtone.apk').write_bytes(sign(b.getvalue()))

