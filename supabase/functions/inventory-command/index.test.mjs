import test from 'node:test'
import assert from 'node:assert/strict'
import { handle } from './index.ts'

test('recusa pedido sem credencial', async () => {
  assert.equal((await handle(new Request('http://local', {method:'POST'}))).status,401)
})
test('usa identidade verificada e encaminha JWT para RLS', async () => {
  const req = new Request('http://local',{method:'POST',headers:{Authorization:'Bearer jwt'},body:JSON.stringify({actor_id:'forjado', operation:'sale'})})
  const urls = []
  const result = await handle(req,'http://local','public-key',async (url, init) => {
    urls.push(url)
    assert.equal(init.headers.Authorization,'Bearer jwt')
    if(url.endsWith('/user')) return Response.json({id:'verificado'})
    assert.equal(JSON.parse(init.body).actor_id,'verificado')
    return Response.json([{new_available:0}])
  })
  assert.equal(result.status,200)
  assert.equal(urls.length,2)
})
