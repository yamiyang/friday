import { expect,it } from 'vitest'
import { createIdentity,FridayClient,MemoryChatStore } from '../src'
import { rumorToMessage } from '../src/message'
it('never downgrades malformed or duplicate reserved control envelopes into chat text',()=>{
 const a=createIdentity().identity.pubkey,b=createIdentity().identity.pubkey
 const base={id:'a'.repeat(64),kind:14,pubkey:a,created_at:1,content:'CONTROL SHOULD BE HIDDEN',tags:[['p',b]]}
 for(const tag of [JSON.stringify({v:1,parts:[{type:'x-agent-activity',data:{}},{type:'status',state:'INVALID'}]}),JSON.stringify({v:99,parts:[{type:'x-agent-activity',data:{}}]})])expect(rumorToMessage({...base,tags:[...base.tags,['friday',tag]]})).toBeNull()
})
it('local control never emits ordinary message and unpaired DM cannot be registered retrospectively',async()=>{
 const a=createIdentity().identity,b=createIdentity().identity
 const store=new MemoryChatStore(),client=new FridayClient({identity:a,store,relays:[]})
 let count=0;client.on('message',()=>count++)
 const sent=await client.send(b.pubkey,'before pairing')
 await client.send(b.pubkey,{text:'',parts:[{type:'x-agent-activity',data:{}}]})
 expect(count).toBe(1)
 const now=Date.now()
 expect(client.activity.accept({author:b.pubkey,conversationId:sent.message.conversationId,participants:sent.message.participants,text:'',parts:[{type:'x-agent-activity',data:{v:1,owner:a.pubkey,agent:b.pubkey,conversation:sent.message.conversationId,request:sent.message.id,seq:1,state:'active',at:now,ttl:8000}}]},now)).toBe(false)
 client.stop()
})
