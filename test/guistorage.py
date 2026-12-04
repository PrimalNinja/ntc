# guistorage.py - the IDE page keeps nothing in the browser: a project is only the .json that Save
# project writes. Opens on the example, ignores a copy an earlier build left in local storage,
# writes nothing to it, and a saved .json opens again.
#   python3 test/guistorage.py hosted/ntc.html OUTDIR   (or src/ntc.html)
# (c) 2026 Cyborg Unicorn Pty Ltd - MIT License
import os, sys, json, asyncio
from playwright.async_api import async_playwright
async def main():
    page = 'file://' + os.path.abspath(sys.argv[1])
    async with async_playwright() as p:
        b = await p.chromium.launch(); ctx = await b.new_context(accept_downloads=True); pg = await ctx.new_page()
        errs = []; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
        await pg.goto(page); await pg.wait_for_timeout(800)
        print('opens on:', await pg.locator('#ge-projectname').inner_text(), '| files', await pg.evaluate('m_objProject.files.length'))
        # an old copy left by an earlier build must not be read
        await pg.evaluate("localStorage.setItem('tinyz80b_project', JSON.stringify({name:'OLD', files:[{id:'f1',name:'Old.bas',text:'Print 1'}], sel:'f1'}))")
        await pg.reload(); await pg.wait_for_timeout(800)
        print('with an old stored copy present, opens on:', await pg.locator('#ge-projectname').inner_text())
        await pg.evaluate("localStorage.clear()")
        # edit, change platform, add a project: nothing goes to storage
        await pg.evaluate("ntcSetProject('MINE', [{ name: 'Main.bas', text: 'Print \"hello\"' }])"); await pg.select_option('#ge-platform', 'zxn'); await pg.wait_for_timeout(600)
        print('after a new project and a platform change: local storage keys', await pg.evaluate('localStorage.length'), '| session storage', await pg.evaluate('sessionStorage.length'), '| asm bytes', len(await pg.evaluate('m_strAsm') or ''))
        async with pg.expect_download() as dl:
            await pg.click('#ge-saveproject')
        d = await dl.value; path = os.path.join(sys.argv[2], d.suggested_filename); await d.save_as(path)
        j = json.load(open(path)); print('Save project wrote', d.suggested_filename, '| keys', sorted(j.keys()), '| platform', j['platform'], '| files', [f['name'] for f in j['files']])
        await pg.reload(); await pg.wait_for_timeout(800)
        print('after a reload:', await pg.locator('#ge-projectname').inner_text())
        await pg.set_input_files('#ge-openfile', path); await pg.wait_for_timeout(800)
        print('after opening the .json:', await pg.locator('#ge-projectname').inner_text(), '| platform', await pg.input_value('#ge-platform'), '| text', await pg.evaluate('m_objProject.files[0].text'))
        print('local storage keys at the end', await pg.evaluate('localStorage.length'), '| page errors', errs)
        await b.close()
asyncio.run(main())
