// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { OptionsForm } from '../src/components/OptionsForm'
afterEach(()=>{cleanup();document.head.querySelectorAll('style').forEach(s=>s.remove())})
it('keeps actual radio dimensions compact with the complete production stylesheet',()=>{
 const style=document.createElement('style');style.textContent=readFileSync('apps/pwa/test/reference/styles.css','utf8');document.head.append(style)
 render(<OptionsForm options={{question:'选方案',choices:['方案一','方案二'],multiple:false}} onOptionsReply={async()=>true}/>)
 const radio=screen.getByRole('radio',{name:'方案一'})
 expect(getComputedStyle(radio).width).not.toBe('100%')
 expect(getComputedStyle(radio).paddingLeft).toBe('0px')
})
