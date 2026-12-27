"""Build consistent Android launcher layers from existing Paperead brand mark.

Android adaptive artboards are 108dp, with a 72dp masked viewport.
Keep the mark at 48dp (2/3 of visible viewport) rather than scaling its
transparent source canvas to the entire layer. Android applies the icon mask.
Usage: python scripts/generate-android-launcher-icons.py [--check]
"""
import argparse
import re
from pathlib import Path
from PIL import Image, ImageDraw
import xml.etree.ElementTree as ET

ROOT=Path(__file__).resolve().parents[1]
RES=ROOT/'src-tauri'/'gen'/'android'/'app'/'src'/'main'/'res'
SOURCE=ROOT/'src-tauri'/'icons'/'icon.png'
DENSITIES={'mdpi':1,'hdpi':1.5,'xhdpi':2,'xxhdpi':3,'xxxhdpi':4}

def place_mark(canvas,logo,width,mono=False):
    mark=logo.resize((width,width),Image.Resampling.LANCZOS)
    if mono:
        monochrome=Image.new('RGBA',mark.size,'#FFFFFFFF')
        monochrome.putalpha(mark.getchannel('A'))
        mark=monochrome
    n=canvas.width
    canvas.alpha_composite(mark,((n-width)//2,(n-width)//2))
    return canvas

def rounded_surface(n,round_mode):
    # Render white launcher background at a high resolution, then resample.
    scale=4
    mask=Image.new('L',(n*scale,n*scale),0)
    draw=ImageDraw.Draw(mask)
    box=(0,0,n*scale-1,n*scale-1)
    if round_mode:draw.ellipse(box,fill=255)
    else:draw.rounded_rectangle(box,radius=round(n*scale*.22),fill=255)
    result=Image.new('RGBA',(n,n),'#FFFFFF')
    result.putalpha(mask.resize((n,n),Image.Resampling.LANCZOS))
    return result

def assets():
    original=Image.open(SOURCE).convert('RGBA')
    box=original.getchannel('A').getbbox()
    assert box is not None
    mark=original.crop(box)
    assert abs(mark.width-mark.height)<=2
    for density,scale in DENSITIES.items():
        out=RES/f'mipmap-{density}'
        n=round(108*scale);logo_w=round(48*scale)
        foreground=place_mark(Image.new('RGBA',(n,n),(0,0,0,0)),mark,logo_w)
        monochrome=place_mark(Image.new('RGBA',(n,n),(0,0,0,0)),mark,logo_w,mono=True)
        yield out/'ic_launcher_foreground.png',foreground
        yield out/'ic_launcher_monochrome.png',monochrome
        # Legacy viewport is already the launcher tile, not a 108dp layer.
        n=round(48*scale);logo_w=round(n*2/3)
        yield out/'ic_launcher.png',place_mark(rounded_surface(n,False),mark,logo_w)
        yield out/'ic_launcher_round.png',place_mark(rounded_surface(n,True),mark,logo_w)

def xml_resources(check):
    ns='{http://schemas.android.com/apk/res/android}'
    for api in (26,33):
        folder=RES/f'mipmap-anydpi-v{api}'
        layers=['    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>',
                '    <background android:drawable="@color/ic_launcher_background"/>']
        if api>=33:layers.append('    <monochrome android:drawable="@mipmap/ic_launcher_monochrome"/>')
        content='<?xml version="1.0" encoding="utf-8"?>\n<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'+'\n'.join(layers)+'\n</adaptive-icon>\n'
        for name in ('ic_launcher.xml','ic_launcher_round.xml'):
            file=folder/name
            if not check:
                folder.mkdir(parents=True,exist_ok=True);file.write_text(content,encoding='utf-8')
            actual=ET.parse(file).getroot()
            assert actual.tag=='adaptive-icon'
            assert actual.find('foreground').get(ns+'drawable')=='@mipmap/ic_launcher_foreground'
            assert actual.find('background').get(ns+'drawable')=='@color/ic_launcher_background'
            if api>=33:assert actual.find('monochrome').get(ns+'drawable')=='@mipmap/ic_launcher_monochrome'
    manifest=RES.parent/'AndroidManifest.xml'
    if not check:
        text=manifest.read_text(encoding='utf-8-sig')
        if 'android:roundIcon=' not in text:
            text=text.replace('android:icon="@mipmap/ic_launcher"','android:icon="@mipmap/ic_launcher"\n        android:roundIcon="@mipmap/ic_launcher_round"',1)
            manifest.write_text(text,encoding='utf-8')
    app=ET.parse(manifest).getroot().find('application')
    assert app.get(ns+'icon')=='@mipmap/ic_launcher' and app.get(ns+'roundIcon')=='@mipmap/ic_launcher_round'
    colors_path=RES/'values'/'colors.xml'
    if not check:
        text=colors_path.read_text(encoding='utf-8-sig')
        cleaned,count=re.subn(r'(<color\s+name="ic_launcher_background"\s*>)[^<]*(</color>)',r'\g<1>#FFFFFFFF\g<2>',text,count=1)
        if not count:cleaned=text.replace('</resources>','    <color name="ic_launcher_background">#FFFFFFFF</color>\n</resources>',1)
        if cleaned!=text:colors_path.write_text(cleaned,encoding='utf-8')
    colors=ET.parse(colors_path).getroot()
    color=colors.find("color[@name='ic_launcher_background']")
    assert color is not None and color.text.upper() in ('#FFFFFF','#FFFFFFFF'), 'launcher background must be white'


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--check',action='store_true')
    args=parser.parse_args()
    count=0
    for path,expected in assets():
        if args.check:
            if not path.exists():raise SystemExit(f'Missing {path.name} in {path.parent.name}')
            actual=Image.open(path).convert('RGBA')
            if actual.size!=expected.size or actual.tobytes()!=expected.tobytes():
                raise SystemExit(f'Launcher resource differs: {path}')
        else:
            path.parent.mkdir(parents=True,exist_ok=True)
            expected.save(path,optimize=True)
        count+=1
    xml_resources(args.check)
    print(f'{count} launcher resources {"verified" if args.check else "created"}; visible adaptive logo 48/72dp (67%).')
if __name__=='__main__':main()
