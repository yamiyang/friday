import { expect, it } from 'vitest'
import { createIdentity, FridayClient, MemoryChatStore } from '../src'
import { MiniRelay } from './helpers'
it('client restart delivers exact encrypted pending wraps and excludes ephemeral controls',async()=>{
 const relay=new MiniRelay(); const store=new MemoryChatStore(), identity=createIdentity().identity
 const recipient=new FridayClient({identity:createIdentity().identity,store:new MemoryChatStore(),relays:['wss://mini'],createSocket:relay.factory,syncTimeoutMs:100})
 const offline=new FridayClient({identity,store,relays:[],syncTimeoutMs:100})
 const {message,results}=await offline.send(recipient.pubkey,{text:'durable offline promise',parts:[{type:'x-promise',data:{v:1,action:'create',id:'11111111-1111-4111-8111-111111111111',title:'durable offline promise',due:2000000000}}]})
 expect(results).toHaveLength(0)
 const meta=await store.getMeta(`friday:outbox:v1:${identity.pubkey}`)
 expect(meta).not.toContain('durable offline promise');expect(JSON.parse(meta!).sends).toHaveLength(1)
 offline.stop()
 const reopened=new FridayClient({identity,store,relays:['wss://mini'],createSocket:relay.factory,syncTimeoutMs:100})
 try {await recipient.start();await reopened.start();await expect.poll(async()=> (await recipient.store.listMessages(message.conversationId)).length).toBe(1);expect((await recipient.store.listMessages(message.conversationId))[0]!.id).toBe(message.id);expect(JSON.parse((await store.getMeta(`friday:outbox:v1:${identity.pubkey}`))!).sends).toHaveLength(0)}
 finally{recipient.stop();reopened.stop();}
})
