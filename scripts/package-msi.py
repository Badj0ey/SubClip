"""Build a per-user x64 MSI from electron-builder output (Windows Python 3.10-3.12)."""
import json
import os
from pathlib import Path
import sys
import uuid
import msilib as m
from msilib import schema, sequence

root = Path(__file__).resolve().parents[1]
os.chdir(root)
version = json.loads(Path('package.json').read_text(encoding='utf8'))['version']
out = Path(sys.argv[1]).resolve()
src = out / 'win-unpacked'
if not m.AMD64 or not (src / 'SubClip.exe').is_file():
    raise RuntimeError('Expected Windows x64 Python and unpacked SubClip')

def guid(key):
    return '{' + str(uuid.uuid5(uuid.NAMESPACE_URL, 'com.badj0ey.subclip/msi/' + key)).upper() + '}'

filename = out / f'SubClip-{version}-x64.msi'
if filename.exists():
    raise FileExistsError(filename)
db = m.init_database(str(filename), schema, 'SubClip Studio', guid('version/'+version), version, 'Badj0ey')

def add(table, *rows):
    m.add_data(db, table, list(rows))

summary = db.GetSummaryInformation(3)
summary.SetProperty(m.PID_WORDCOUNT, 10)  # compressed, long names, standard user
summary.SetProperty(m.PID_PAGECOUNT, 500)
summary.Persist()
upgrade = guid('upgrade')
add('Property', ('UpgradeCode',upgrade), ('INSTALLLEVEL','1'), ('ARPPRODUCTICON','SubClip.ico'),
    ('SecureCustomProperties','PREVIOUSVERSION;NEWERVERSION'), ('ARPNOMODIFY','1'))
add('Upgrade', (upgrade,None,version,None,0,None,'PREVIOUSVERSION'),
    (upgrade,version,None,None,2,None,'NEWERVERSION'))
add('LaunchCondition', ('Installed OR NOT NEWERVERSION','A newer version of SubClip Studio is installed.'))
for table in sequence.tables:
    rows = [(action,cond, 1450 if action == 'RemoveExistingProducts' else 350 if action == 'LaunchConditions' else order)
            for action,cond,order in getattr(sequence,table) if order > 0]
    add(table,*rows)
add('Directory', ('TARGETDIR',None,'SourceDir'),('LocalAppDataFolder','TARGETDIR','.'),
    ('DesktopFolder','TARGETDIR','.'),('ProgramMenuFolder','TARGETDIR','.'),
    ('UserPrograms','LocalAppDataFolder','Programs'),
    ('INSTALLDIR','UserPrograms','SUBCLI~1|SubClip Studio'))
add('Feature',('Studio',None,'SubClip Studio',None,1,1,'INSTALLDIR',0))
add('Icon',('SubClip.ico',m.Binary(str(root/'build/icon.ico'))))
dirs = {src:'INSTALLDIR'}
cab = m.CAB('SubClip.cab')
files = []
for path in sorted(src.rglob('*')):
    parent = dirs[path.parent]
    if path.is_dir():
        key = 'Dir%d' % len(dirs)
        add('Directory',(key,parent,'D%06d|%s' % (len(dirs),path.name)))
        dirs[path] = key
        continue
    rel = path.relative_to(src).as_posix()
    ident = 'F%06d' % (len(files)+1)
    reg = 'R'+ident
    seq,_ = cab.append(str(path),path.name,ident)
    add('Component',(ident,guid('file/'+rel),parent,260,None,reg))
    add('FeatureComponents',('Studio',ident))
    add('Registry',(reg,1,r'Software\Badj0ey\SubClipStudio\Components',rel,version,ident))
    add('File',(ident,ident,ident+'|'+path.name,path.stat().st_size,None,None,512,seq))
    files.append((ident,rel))
    if rel == 'SubClip.exe':
        for folder in ['DesktopFolder','ProgramMenuFolder']:
            add('Shortcut',('Open'+folder,folder,'SUBCLI~1|SubClip Studio',ident,
                '[#'+ident+']',None,'SubClip Studio',None,'SubClip.ico',0,1,'INSTALLDIR'))
for key in dirs.values():
    add('RemoveFile',('Clean'+key,'F000001',None,key,2))
cab.commit(db)
db.Commit()
print(filename,len(files),'files')
