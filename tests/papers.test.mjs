import test from 'node:test'
import assert from 'node:assert/strict'
import { research } from '../server/research.mjs'
const title = 'Dynamics of Planetary Orbits'
const source = (id, year, family = 'River', name = title) => ({
  title: [name],
  DOI: '10.1234/' + id,
  author: [{ given: 'A', family }],
  published: { 'date-parts': [[year]] },
})
const entry = (id = '1706.01234v2', name = title) =>
  '<entry><id>http://arxiv.org/abs/' +
  id +
  '</id><title>' +
  name +
  '</title><author><name>A. River</name></author><published>2017-06-02T05:00:00Z</published><summary>Example.</summary></entry>'
const feed =
  '<feed xmlns="http://www.w3.org/2005/Atom">' +
  entry() +
  entry('1706.99999v1', 'Different title') +
  '</feed>'
const duplicates = Array.from({ length: 8 }, (_, i) => source('v' + i, 2025))
async function find(query, items, xml, signal = AbortSignal.timeout(1500)) {
  const urls = []
  const fetcher = async (url, opts) => {
    urls.push(new URL(url))
    assert.equal(opts.redirect, 'error')
    if (urls.at(-1).hostname === 'api.crossref.org') return Response.json({ message: { items } })
    return typeof xml === 'function' ? xml() : new Response(xml)
  }
  return { ...(await research('paper', query, signal, { fetcher })), urls }
}
test('precise paper search ranks first release, collapses duplicate DOIs and never sends author/query tails to arXiv', async () => {
  const result = await find(
    title + ' River 2017',
    [...duplicates, source('other', 2017, 'Lee', 'Calculus on Complex Manifolds')],
    feed,
  )
  assert.equal(result.urls.length, 2)
  assert.equal(result.urls[1].hostname, 'export.arxiv.org')
  assert.equal(result.urls[1].searchParams.get('search_query'), 'ti:"' + title + '"')
  assert.ok(!result.urls[1].href.includes('River') && !result.urls[1].href.includes('2017'))
  assert.equal(result.sources.length, 1)
  assert.equal(result.sources[0].url, 'https://arxiv.org/abs/1706.01234')
  assert.equal(result.sources[0].date, '2017-06-02')
  assert.match(result.body, /预印本/)
})
test('stored bibliographic abstracts are complete or missing. Discovery still returns bounded excerpts only', async () => {
  const long = 'A '.repeat(810) + 'END_OF_ABSTRACT'
  const one = await find(title + ' River 2017', duplicates, feed.replace('Example.', long))
  assert.equal(one.sources[0].record.abstract, long)
  assert(!JSON.stringify(one.sources).includes('END_OF_ABSTRACT'))
  const oversize = 'Z '.repeat(2800)
  const two = await find(title + ' River 2017', duplicates, feed.replace('Example.', oversize))
  assert.equal(two.sources[0].record.abstract, '')
  const three = await find(title + ' 2017', [{ ...source('extra', 2017), abstract: oversize }], feed)
  assert.equal(three.sources[0].record.abstract, '')
})
test('matching year in Crossref avoids an extra metadata request and keeps independent authors distinct', async () => {
  const result = await find(
    title + ' 2017',
    [...duplicates, source('a', 2017), source('b', 2017, 'Cole'), source('A', 2017)],
    feed,
  )
  assert.equal(result.urls.length, 1)
  assert.deepEqual(
    result.sources.map(x => x.url),
    ['https://doi.org/10.1234/a', 'https://doi.org/10.1234/b'],
  )
})
test('duplicate Crossref rows without explicit year prefer earliest release, without flooding top five', async () => {
  const r = await find(title, duplicates, feed)
  assert.equal(r.sources.length, 1)
  assert.equal(r.sources[0].date, '2017-06-02')
})
test('general research terms do not trigger additional destinations or create fake original papers', async () => {
  const result = await find('observing exoplanets 2017', duplicates, feed)
  assert.equal(result.urls.length, 1)
  assert.equal(result.sources.length, 1)
  assert.match(result.body, /未核实.*2017/)
})
test('unavailable archive and untrusted XML leave a clear incomplete result with legitimate Crossref source', async () => {
  for (const xml of [
    () => new Response('rate limited', { status: 429 }),
    'bad xml',
    '<!DOCTYPE feed><feed>' + entry() + '</feed>',
  ]) {
    const result = await find(title + ' 2017', duplicates, xml)
    assert.equal(result.sources.length, 1)
    assert.match(result.body, /补查未完成/)
    assert.match(result.body, /未核实.*2017/)
    assert.match(result.sources[0].url, /doi.org/)
  }
})
test('no arbitrary URL can be introduced as an archive work, and cancellation is respected', async () => {
  const bad = '<feed>' + entry('1706.01234?apikey=hidden') + '</feed>'
  const r = await find(title + ' 2017', duplicates, bad)
  assert.ok(!r.body.includes('hidden'))
  const ctrl = new AbortController()
  await assert.rejects(
    () =>
      find(
        title + ' 2017',
        duplicates,
        () => {
          ctrl.abort()
          throw ctrl.signal.reason
        },
        ctrl.signal,
      ),
    { name: 'AbortError' },
  )
})
