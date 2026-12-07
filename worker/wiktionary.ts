import type { BritishForm, BritishPronunciation, PronunciationRecording } from '../shared/britishDictionary'

const wiktionary = 'https://en.wiktionary.org'
const commons = 'https://commons.wikimedia.org'
const userAgent = 'SpeakBuddyAI/1.0 (https://github.com/rom41g/speakBuddy_ai)'
const british = /^(?:uk|u\.k\.|gb|en-gb|british(?: english)?|rp|received pronunciation|ssbe?|mle|(?:standard )?southern (?:british|english|england)|general british|england|northern england|london|scotland|wales|northern ireland)$/i
const otherAccent = /^(?:us|u\.s\.|en-us|ga|(?:general |north )?american|(?:atlantic )?canada|ca|canadian|california|aus|au|australian?|nz|new zealand|ireland|irish)$/i

async function wikiQuery<T>(origin: string, query: Record<string, string>, signal: AbortSignal) {
  const search = new URLSearchParams({ ...query, action: 'query', format: 'json', formatversion: '2', redirects: '1' })
  const response = await fetch(`${origin}/w/api.php?${search}`, {
    headers: { 'User-Agent': userAgent, Accept: 'application/json' },
    signal,
  })
  if (!response.ok) throw new Error('Wikimedia lookup failed')
  const data = (await response.json()) as { error?: unknown; query?: { pages?: T[] } }
  if (data.error) throw new Error('Wikimedia lookup failed')
  return data.query?.pages ?? []
}

function phonemes(value: string) {
  return /^\/([\p{L}\p{M}.'()‿ ‑-]{1,90})\/(?:<[^<>]+>)*$/u.exec(value.trim())?.[1]
}

function accent(labels: string[]) {
  const tags = labels.flatMap((label) => label.split(',')).map((tag) => tag.trim())
  if (tags.some((tag) => british.test(tag))) return 'uk'
  if (tags.some((tag) => otherAccent.test(tag))) return 'other'
}

function englishEntry(wikitext: string) {
  return wikitext.split(/^==[ \t]*English[ \t]*==[ \t]*\r?$/m)[1]
    ?.split(/^==[^=\n].*?==[ \t]*\r?$/m)[0]
}

function wiktionaryVariants(english: string) {
  const sections = english.split(/^={3,6}[ \t]*([^=\n]+?)[ \t]*={3,6}[ \t]*\r?$/m)
  const forms = new Set<string>()
  const files = new Map<string, string | undefined>()
  for (let index = 1; index < sections.length; index += 2) {
    if (!/^Pronunciation(?: \d+)?$/i.test(sections[index])) continue
    const parents: { region?: 'uk' | 'other'; variants: string[] }[] = []
    for (const line of sections[index + 1].split('\n')) {
      const depth = /^\s*(\*+)/.exec(line)?.[1].length
      if (!depth || depth > 12) continue
      const parent = parents[depth - 1]
      parents.length = depth
      const templates = [...line.matchAll(/\{\{(IPA|audio|a|enPR)\|([^{}\r\n]*)\}\}/gi)]
        .map(([, name, args]) => ({ name: name.toLowerCase(), args: args.split('|') }))
        .filter(({ name, args }) => name === 'enpr' || args[0] === 'en')
      const labels = templates.filter(({ name }) => name !== 'audio').flatMap(({ name, args }) =>
        name === 'a' ? args.slice(1) : args.flatMap((arg) => arg.match(/^aa?=(.+)$/)?.[1] ?? []),
      )
      const region = accent(labels) ?? parent?.region
      const variants = templates.filter(({ name }) => name === 'ipa')
        .flatMap(({ args }) => args.slice(1).flatMap((arg) => {
          const ipa = phonemes(arg)
          return ipa && !ipa.startsWith('-') ? [ipa] : []
        }))
      if (region === 'uk') variants.forEach((ipa) => forms.add(ipa))
      const inherited = region === parent?.region ? parent?.variants ?? [] : []
      parents[depth] = { region, variants: variants.length ? variants : inherited }

      for (const { name, args } of templates) {
        if (name !== 'audio') continue
        const file = args[1]?.trim()
        if (!file || file.length > 200 || !/\.(?:ogg|oga|wav|mp3|flac)$/i.test(file) || /[\[\]<>|?#]/.test(file)) continue
        const tags = args.slice(2).flatMap((arg) => arg.match(/^aa?=(.+)$/)?.[1] ?? [])
        const recordingRegion = accent(tags) ?? (/^en[-_](?:uk|gb)[-_]/i.test(file) ? 'uk' : tags.length ? undefined : region)
        if (recordingRegion !== 'uk' || /^en[-_](?:us|ca|au|nz|ie)[-_]/i.test(file)) continue
        const declared = args.find((arg) => arg.startsWith('IPA='))?.slice(4)
        const explicit = declared && phonemes(declared)
        const current = parents[depth].variants
        const ipa = explicit ? (explicit.startsWith('-') ? undefined : explicit)
          : region !== 'other' && current.length === 1 ? current[0] : undefined
        if (ipa) forms.add(ipa)
        if (files.size < 6 && !files.has(file)) files.set(file, ipa)
      }
    }
  }
  const translations = sections.flatMap((section, index) => {
    if (sections[index - 1] !== 'Translations') return []
    return (section.match(/^\*+\s*Russian:.*$/gm) ?? []).flatMap((line) =>
      [...line.matchAll(/\{\{tt?\+?\|ru\|([\p{Script=Cyrillic}\p{M} -]{1,40})(?=\||\}\})/gu)]
        .map(([, word]) => word.trim().normalize('NFD').replace(/\u0301/g, '').normalize('NFC')),
    )
  })
  const ru = [...new Set(translations.filter(Boolean))].slice(0, 3).join(', ')
  return { forms: [...forms].slice(0, 6), files, ru }
}

async function recordings(files: string[], signal: AbortSignal) {
  type Media = { title: string; videoinfo?: { url?: string; derivatives?: { src: string; type: string }[] }[] }
  const pages = await wikiQuery<Media>(commons, {
    titles: files.map((name) => `File:${name}`).join('|'),
    prop: 'videoinfo',
    viprop: 'url|derivatives',
  }, signal)
  const result = new Map<string, PronunciationRecording>()
  for (const page of pages) {
    const info = page.videoinfo?.[0]
    const audio = info?.derivatives?.find(({ type }) => type === 'audio/mpeg')?.src ?? info?.url
    if (!audio || !/^https:\/\/upload\.wikimedia\.org\/wikipedia\/commons\//.test(audio)) continue
    result.set(page.title.replace(/^File:/, '').replaceAll('_', ' ').toLowerCase(), {
      audioUrl: audio.split('?')[0],
      creditUrl: `${commons}/wiki/${encodeURIComponent(page.title.replaceAll(' ', '_'))}`,
    })
  }
  return result
}

export async function wiktionaryPronunciation(word: string, signal: AbortSignal): Promise<BritishPronunciation | undefined> {
  type Page = { title: string; revisions?: { slots?: { main?: { content?: string } } }[] }
  const capitalised = word.replace(/\b[a-z]/g, (letter) => letter.toUpperCase())
  const pages = await wikiQuery<Page>(wiktionary, {
    titles: [word, capitalised].join('|'), prop: 'revisions', rvprop: 'content', rvslots: 'main',
  }, signal)
  const entries = pages.flatMap(({ title, revisions }) => {
    const english = englishEntry(revisions?.[0]?.slots?.main?.content ?? '')
    return english ? [{ title, english }] : []
  })
  const page = entries.find(({ title }) => title === word) ?? entries[0]
  if (!page) return undefined

  const variants = wiktionaryVariants(page.english)
  const forms: BritishForm[] = variants.forms.map((ipa) => ({ ipa }))
  const entry: BritishPronunciation = {
    word: page.title, forms, source: 'wiktionary',
    url: `${wiktionary}/wiki/${encodeURIComponent(page.title.replaceAll(' ', '_'))}#English`,
    ru: variants.ru || undefined,
  }
  if (!variants.files.size) return entry

  const media = await recordings([...variants.files.keys()], signal).catch(() => undefined)
  for (const [file, ipa] of variants.files) {
    const recording = media?.get(file.replaceAll('_', ' ').toLowerCase())
    if (!recording) continue
    const form = forms.find((item) => item.ipa === ipa)
    if (form) form.recording ??= recording
    else entry.recording ??= recording
  }
  return entry
}
