// Pure dictionary and rule engine. It does not use the network or a model.
export type StudyWord = { text: string; gloss?: string; note?: string };
export type StudyLineContext = { previous?: string; next?: string };
export type OfflineLexicon = {
  version: 1;
  entries: readonly (readonly string[])[];
  forms: Readonly<Record<string, readonly number[] | undefined>>;
};

const jp = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}々〆ー]/u;
const segmenter = new Intl.Segmenter('ja', { granularity: 'word' });
const particles: Record<string, string> = {
  は: '话题助词', が: '主语标记', を: '宾语标记', の: '所属／修饰助词',
  に: '时间／对象助词', で: '地点／手段助词', へ: '方向助词', と: '并列／引用助词',
  も: '也', や: '列举助词', ね: '确认语气', よ: '强调语气', な: '感叹语气',
  か: '疑问语气', かな: '自问：……吗', かい: '询问语气',
  けど: '不过', だけど: '不过', でも: '可是／即使', けれど: '不过',
  から: '从／因为', まで: '直到', だけ: '仅仅', しか: '只……',
  より: '比较：比……', ほど: '到……的程度', のに: '明明……却', のは: '提出话题',
  ながら: '一边……一边', まま: '保持原样', ず: '不……',
  なら: '如果……', たら: '如果／当……时', そう: '好像……', ように: '为了／但愿',
  ない: '不／没有', んだ: '解释语气', ような: '像……一样的', じゃない: '不是',
  はず: '应该能／照理会', よりも: '比……更', なくたって: '即使不……', なくても: '即使不……',
  ては: '每当……就……', ながらも: '虽然……仍然',
  って: '引用／提示话题', んじゃないか: '是不是……', のではないか: '是不是……',
  では: '在……／以……为话题'
};

const commonWords: Record<string, string> = {
  まだ: '还／仍然', そば: '身旁', すべ: '办法', よく: '经常／很好地',
  おぼつかない: '不稳／心里没底', どうでもいい: '无所谓', あぁ: '啊',
  人: '人／别人', 思い出す: '想起', 報いる: '给予回报', 当たる: '碰到／击中',
  合う: '合适／相合', 似合う: '相配', 見え透く: '一眼就能看穿', 夢: '梦／梦想',
  におい: '气味', 輝く: '闪耀', 逃げる: '逃避／逃走', 躊躇う: '犹豫',
  慰める: '安慰', なぐさめる: '安慰', なる: '变成', する: '做', いる: '在／待着',
  怖い: '害怕／可怕', 珍しい: '少见', 空: '天空', 君: '你', 変わる: '改变',
  瞬間: '瞬间', 限り: '限度／只要', 追い: '追逐', よろめき: '踉跄',
  はかなく: '短暂而虚幻地', いたい: '想待着', 色めき: '绽出光彩／兴奋',
  なぐさめた: '安慰', なって: '变得', してた: '曾经做过', して: '做／接续',
  歳: '年龄／岁数', よそに: '置于一边', 踊る: '跳舞', 一緒: '一起',
  ときめき: '心动', 今にも: '眼看就要', もう: '已／再', ただ: '只是',
  きみ: '你', ぼく: '我', だれ: '谁', 誰: '谁', こと: '事情／这件事',
  人前: '别人面前', おかえり: '你回来了',
  やる: '做／办', 見える: '看见', 教える: '告诉／教', 愛する: '爱',
  泣く: '哭', 傷つける: '伤害', 立てる: '立起', 言う: '说',
  優しい: '温柔', やさしい: '温柔', 切ない: '酸楚', 激しい: '强烈', 強い: '强',
  さす: '撑开／伸出', つかまえる: '抓住', いらない: '不需要',
  ぼくら: '我们', もう一人: '另一个人', 波風: '风浪', 吹く: '吹', 進む: '前进',
  わき: '旁边／腋下', ビラ: '传单', 濡れる: '淋湿／沾湿', 消える: '消失',
  気持ち: '心情', ひと: '人', 手: '手／方法', 慣れる: '习惯', しゃべる: '说话',
  蓋: '盖子', さ: '感叹／断定语气', ほどける: '解开／松开', 潰す: '压碎',
  歪む: '扭曲', 亡くなる: '去世', なくなる: '消失／没有了',
  泣き出す: '哭起来', 崩れる: '崩塌', 争う: '争夺／争执',
  忘れる: '忘记', 見つける: '发现／找到', 止める: '停止', 揺れる: '摇晃',
  終わる: '结束', 行く: '去', 照らす: '照亮', 嫌う: '讨厌', ほう: '一方／方向',
  汚す: '弄脏／玷污', 決して: '绝对', けっして: '绝对', やさしく: '温柔地',
  誰も: '所有人／谁也', だれも: '所有人／谁也', その: '那个', この: '这个', あの: '那个'
};

const spellingVariants: Record<string, string> = {
  見えすく: '見え透く', 混ざりあう: '混ざり合う', かすれる: '掠れる',
  手離す: '手放す', 泣きだす: '泣き出す', ぬれる: '濡れる'
};

type Voice = 'potential' | 'passive' | 'causative' | 'ambiguous';
type Form = 'negative' | 'negativeRequest' | 'desire' | 'negativeDesire' | 'transition' | 'likely' | 'concessive' | 'nominal' | 'ongoing' | 'excess';
type Grammar = { voice?: Voice; form?: Form };
type Candidate = { lemma: string; senses: string[]; inflected: boolean; grammar?: Grammar };
type Ending = [surface: string, lemma: string, kind: string, grammar?: Grammar];
const endings: Ending[] = [];
function addEndings(kind: string, lemma: string, suffixes: string[], grammar?: Grammar) {
  for (const suffix of suffixes) if (suffix) endings.push([suffix, lemma, kind, grammar]);
}

// Inflected verbs can carry several grammatical features on a single dictionary stem.
function addVerbForms(kind: string, lemma: string, stem: string, voice?: Voice) {
  const add = (suffixes: string[], form?: Form) =>
    addEndings(kind, lemma, suffixes.map((suffix) => stem + suffix), { voice, form });
  if (voice) add(['る', 'た', 'て', 'ている', 'ていた', 'ていく', 'てく', 'てきた', 'てる', 'てた']);
  add(['ない', 'なかった', 'なく', 'ず', 'ずに'], 'negative');
  add(['ないで'], 'negativeRequest');
  add(['たい', 'たく', 'たくて', 'たかった'], 'desire');
  add(['たくない', 'たくなかった'], 'negativeDesire');
  add(['なくなる', 'なくなって', 'なくなった'], 'transition');
}

function addAuxiliaryForms(kind: string, lemma: string, te: string) {
  addEndings(kind, lemma, ['いく', 'く', 'いった', 'いて', 'いた', 'いる', 'る', 'た', 'きた'].map((form) => te + form), { form: 'ongoing' });
  addEndings(kind, lemma, [te + 'も'], { form: 'concessive' });
}

addVerbForms('v1', 'る', '');
addVerbForms('v1', 'る', 'られ', 'ambiguous');
addVerbForms('v1', 'る', 'させ', 'causative');
addAuxiliaryForms('v1', 'る', 'て');
addEndings('v1', 'る', ['すぎる', 'すぎた', '過ぎる', '過ぎた'], { form: 'excess' });
addEndings('v1', 'る', [
  'た','て','たい','ない','なかった','なく','なくて','ず','ます','ました','ません',
  'れば','よう','ろ','られる','られた','られて','られない','られず','させる','させて',
  'てる','ている','てた','ていて','てきた','てたい','ても','ちゃう','ちゃった','たり','たら',
  'そう','たくて','なくたって','なくても'
]);
const godan: [string, string, string, string, string, string][] = [
  ['う','わ','い','え','お','っ'], ['く','か','き','け','こ','い'],
  ['ぐ','が','ぎ','げ','ご','い'], ['す','さ','し','せ','そ','し'],
  ['つ','た','ち','て','と','っ'], ['ぬ','な','に','ね','の','ん'],
  ['ぶ','ば','び','べ','ぼ','ん'], ['む','ま','み','め','も','ん'],
  ['る','ら','り','れ','ろ','っ']
];
for (const [lemma, a, i, e, o, sound] of godan) {
  const voiced = 'ぐぬぶむ'.includes(lemma);
  const past = sound + (voiced ? 'だ' : 'た');
  const te = sound + (voiced ? 'で' : 'て');
  addEndings('v5', lemma, [a + 'ない', a + 'なかった', a + 'なく', a + 'ず', a + 'ずに'], { form: 'negative' });
  addEndings('v5', lemma, [a + 'ないで'], { form: 'negativeRequest' });
  addEndings('v5', lemma, [a + 'なくなる', a + 'なくなって', a + 'なくなった'], { form: 'transition' });
  addEndings('v5', lemma, ['たい', 'たく', 'たくて', 'たかった'].map((form) => i + form), { form: 'desire' });
  addEndings('v5', lemma, [i + 'たくない', i + 'たくなかった'], { form: 'negativeDesire' });
  addEndings('v5', lemma, [i + 'そう'], { form: 'likely' });
  addVerbForms('v5', lemma, e, 'potential');
  addVerbForms('v5', lemma, a + 'れ', 'passive');
  addVerbForms('v5', lemma, a + 'せ', 'causative');
  addAuxiliaryForms('v5', lemma, te);
  addEndings('v5', lemma, ['すぎる', 'すぎた', '過ぎる', '過ぎた'].map((form) => i + form), { form: 'excess' });
  addEndings('v5', lemma, [
    past, te, past + 'り', past + 'ら', te + 'る', te + 'いる', te + 'た', te + 'いて', te + 'きた', te + 'たい', te + 'も',
    a + 'ない', a + 'なかった', a + 'なくて', a + 'ず', a + 'れる', a + 'れた',
    a + 'れない', a + 'れず', a + 'せる', i + 'たい',
    i + 'ます', i + 'ました', i + 'ません', e + 'ば',
    a + 'なくたって', a + 'なくても', i + 'そう', i, e, o + 'う'
  ]);
}
addVerbForms('vs', 'する', 'され', 'passive');
addVerbForms('vs', 'する', 'させ', 'causative');
addEndings('vs', 'する', ['したい', 'したく', 'したくて', 'したかった'], { form: 'desire' });
addEndings('vs', 'する', ['したくない'], { form: 'negativeDesire' });
addEndings('vs', 'する', ['しないで', 'せずに'], { form: 'negativeRequest' });
addAuxiliaryForms('vs', 'する', 'して');
addEndings('vs', 'する', ['した','して','したり','したら','しない','せず','してる','してた','してきた','しよう','します','される','された','されて','されない']);
addEndings('vk', '来る', ['来た','来て','来ない','来なかった','来れば','来よう','来ます','来なくたって','来なくても']);
addEndings('vk', 'くる', ['きた','きて','こない','こなかった','くれば','こよう','きます','こなくたって','こなくても']);
addEndings('adj-i', 'い', ['く','くて','くない','かった','ければ','くなかった','そう']);
addEndings('adj-i', 'い', ['さ'], { form: 'nominal' });
addEndings('v1', 'る', ['そう'], { form: 'likely' });
endings.sort((a, b) => b[0].length - a[0].length);
const endingsByLastCharacter = new Map<string, Ending[]>();
for (const ending of endings) {
  const key = ending[0].at(-1)!;
  const matches = endingsByLastCharacter.get(key) ?? [];
  matches.push(ending);
  endingsByLastCharacter.set(key, matches);
}

function lookup(text: string, dictionary: OfflineLexicon, allowStem = false): Candidate | undefined {
  const form = text.normalize('NFKC');
  const defs = (lemma: string, kind?: string) => {
    const entries = dictionary.forms[spellingVariants[lemma] ?? lemma]?.map((id) => dictionary.entries[id]) ?? [];
    return entries.filter((entry) => !kind || entry[0].split(/[ ,]+/).includes(kind));
  };
  const direct = defs(form);
  if (Object.hasOwn(commonWords, form)) return {
    lemma: form, senses: [...new Set([commonWords[form], ...direct.flatMap((entry) => entry.slice(1))])],
    inflected: false
  };
  const ordinary = direct.length ? {
    lemma: form, senses: [...new Set(direct.flatMap((entry) => entry.slice(1)))], inflected: false as const
  } : undefined;
  const familiar = (lemma: string) => commonWords[lemma] || commonWords[spellingVariants[lemma]];
  const build = (lemma: string, entries: readonly (readonly string[])[], grammar?: Grammar): Candidate =>
    ({ lemma, inflected: true, grammar,
      senses: [...new Set([familiar(lemma), ...entries.flatMap((entry) => entry.slice(1))].filter(Boolean))] });
  if (form.length < 2) return ordinary;
  if (/^[行往逝]っ(?:て|た)$/.test(form)) {
    const lemma = form[0] + 'く';
    const senses = defs(lemma, 'v5').flatMap((entry) => entry.slice(1));
    if (senses.length) return { lemma, senses, inflected: true };
  }
  let preferred: Candidate | undefined;
  let preferredWeight = -Infinity;
  for (const [suffix, replacement, kind, grammar] of endingsByLastCharacter.get(form.at(-1)!) ?? []) {
    if (!form.endsWith(suffix)) continue;
    const lemma = form.slice(0, -suffix.length) + replacement;
    // A short okurigana-only fragment is usually not a full inflected word.
    if (lemma.length === 1 && kind !== 'vk') continue;
    const entries = defs(lemma, kind);
    if (!entries.length) continue;
    // A coincidental potential form must not displace a plain verb with the same
    // spelling (傷つけて can otherwise be derived from 傷つく).
    const weight = suffix.length * .32 + (grammar ? 1.2 : 0)
      + (familiar(lemma) ? 3 : 0) + (spellingVariants[lemma] ? 1 : 0)
      - (grammar?.voice === 'potential' ? 1.8 : 0);
    if (weight <= preferredWeight) continue;
    preferred = build(lemma, entries, grammar);
    preferredWeight = weight;
  }
  if (ordinary && preferredWeight < 2.05) return ordinary;
  if (preferred) return preferred;
  if (ordinary) return ordinary;
  if (allowStem) {
    const lemma = form + 'る';
    const entries = defs(lemma, 'v1');
    if (entries.length) return build(lemma, entries);
  }
  return undefined;
}

export function studyLemma(text: string, dictionary: OfflineLexicon): string | undefined {
  return lookup(text, dictionary, true)?.lemma;
}

function grammarMeaning(word: string, left: string, right: string): string | undefined {
  if (word === 'そう' && /^(?:言|思|考|聞|書|答|話|信)/u.test(right)) return '这样';
  if (word === 'かい' && !right.replace(/[？?！!。]/gu, '')) return '吗（询问）';
  if (word === 'の' && /^[？?]/u.test(right)) return '询问语气';
  if (word === 'では' && /^ない/u.test(right)) return '并不是';
  if (word === 'では' && !left) return '那么';
  if (word === 'は' && /たく$/u.test(left) && /^ない/u.test(right)) return '强调后面的否定';
  if (word === 'で' && /(?:この手|その手|あの手|手)$/u.test(left)) return '用这只手／凭双手';
  if (word === 'の' && /^(?:閉まる|開く|落ちる|降る|沈む|響く)(?:音|声|夜|日|街|空)/u.test(right))
    return '从句主语助词';
  if (word === 'の' && (/^(?:かな|か$|だ|です|さ$|よ$)/.test(right) ||
    (!right && /(?:ない|たい|いい|[たるうむくすぶぐぬ])$/u.test(left)))) return '说明语气';
  if (word === 'と' && (/^(?:思|言|信じ|願|考|誓|決め)/.test(right) || (!right && /(?:だ|い|ない)$/u.test(left)))) return '引用助词';
  if (word === 'と' && /^(?:出会|会|いた|踊|過ご|話|歩)/u.test(right)) return '和……一起';
  if (word === 'な' && right && /(?:そう|よう|気|か|的)$/u.test(left)) return '连接后面的名词';
  if (word === 'な' && right && /(?:孤独|静か|綺麗|きれい|不思議|大切|大事|自由|無理|素直|好き|嫌い)$/u.test(left))
    return '连接后面的名词';
  if (word === 'から') {
    if (/(?:い|ない|かった|だから|した|れる|いる|よう)$/u.test(left)) return '因为……';
    if (/(?:室|屋|駅|窓|胸|中|空|隣|海|前|今|日|君|僕|私|眠り|夢)$/u.test(left)) return '从……';
  }
  if (word === 'を' && /^(?:通|渡|歩|走|飛|越|抜け|過ぎ|進|出る)/u.test(right)) return '经过的路径';
  if (word === 'で' && /^(?:歌|なぐさめ|慰め|作|書|包|埋)/u.test(right)) return '用……／凭……';
  if (word === 'に' && /^(?:なっ|なる|なり)/u.test(right)) return '变成的结果';
  if (word === 'に' && /^(?:当た|あた|向か|伝え|言|触れ)/u.test(right)) return '动作的对象';
  if (word === 'に' && /^(?:して|した|する)/u.test(right)) return '作为……';
  if (word === 'に' && /言葉$/u.test(left) && /^(?:でき|出来|し)/u.test(right)) return '化成言语';
  if (word === 'に' && /心$/u.test(left) && /^(?:コーヒー|栄養|休息|癒し)/u.test(right)) return '给……';
  if (word === 'に' && /(?:胸|心|部屋|場所|街|中)$/u.test(left)) return '在……';
  if (word === 'で' && /(?:そば|傍|隣|近く)$/u.test(left)) return '在（某处）';
  if (word === 'で' && /(?:香り|におい|匂い|音|声)$/u.test(left)) return '因为……／由……';
  if (word === 'は' && /(?:して|って|いて|んで|めて|べて|れて)$/u.test(left) && !right) return '反复做……的语气';
  return particles[word];
}

function contextMeaning(
  lemma: string, left: string, right: string, line: string, nearby: string,
  surface: string
): string | undefined {
  if (/^(?:かける|掛ける|懸ける|架ける)$/.test(lemma)) {
    if (/電話(?:を)?$/u.test(left)) return '打电话';
    if (/(?:眼鏡|メガネ|めがね)(?:を)?$/u.test(left)) return '戴（眼镜）';
    if (/(?:時間|手間)(?:を)?$/u.test(left)) return '花费（时间或工夫）';
    if (/声(?:を)?$/u.test(left)) return '搭话／出声招呼';
    if (/(?:魔法|呪い)(?:を)?$/u.test(left)) return '施加';
    if (/(?:蓋|ふた|フタ)(?:を)?$/u.test(left)) return '盖上';
  }
  if (/^(?:あたる|当たる)$/.test(lemma)) {
    if (/(?:私|僕|俺|彼|君|人|家族)に$/u.test(left) && /(?:不安|怒|珍しく|辛|いらいら)/u.test(line))
      return '冲人发脾气';
    if (/日差し|光|風/u.test(line)) return '照到／吹到';
  }
  if (/^(?:流す|ながす)$/.test(lemma) && /(?:聞|聴|音楽|メロディ|歌|曲)/u.test(left + right))
    return '播放（音乐）';
  if (/^(?:追う|おう|追い)$/.test(lemma) && /夢を$/u.test(left)) return '追寻';
  if (/^(?:聞こえる|きこえる)$/.test(lemma))
    return /から$/u.test(left) && /(?:音|声|歌)/u.test(nearby) ? '传来' : '听得见';
  if (/^(?:濡らす|ぬらす)$/.test(lemma) && /涙/u.test(right)) return '打湿';
  if (/^(?:夢|ゆめ)$/.test(lemma) && /^(?:を)?(?:追|叶|かな)/u.test(right)) return '梦想';
  if (/^(?:下げる|さげる)$/.test(lemma)) {
    if (/(?:微熱|熱)を$/u.test(left)) return '让烧退下去';
    if (/(?:温度|音量|値段)を$/u.test(left)) return '降下来';
  }
  if (/^(?:方|ほう)$/.test(lemma) && /^が(?:怖|恐|良|よ|好|多|少|早|遅|楽|つら)/u.test(right)) return '比较的这一方';
  if (/^(?:刻む|きざむ)$/.test(lemma) && (/^(?:針|時|時間|リズム)/u.test(right) || /(?:[0-9二]人|時|時間|リズム)(?:を)?$/u.test(left))) return '刻下（时间／节拍）';
  if (/^(?:印|しるし)$/.test(lemma) && /(?:カレンダー|地図|手帳|目印)/u.test(left)) return '记号';
  if (/^(?:掠れる|かすれる|掠れた)$/.test(lemma) && /(?:歌|声|メロディ|音)/u.test(right)) return '沙哑／微弱';
  if (lemma === 'メモリー' && /(?:溢れ|あふれ|想い|思い出)/u.test(left)) return '回忆';
  if (/^(?:なる|なって|なった|なっていく)$/.test(lemma) && /に$/u.test(left))
    return /ていく$/u.test(surface) ? '渐渐变成' : '变得';
  if (/^(?:方|ほう)$/.test(lemma) && /(?:う|れる|る|ない)の?$/u.test(left)) return '……的一方';
  if (/^(?:続ける|つづける)$/.test(lemma) && /[いきぎしちにびみりえ]$/u.test(left))
    return /てきた$/u.test(surface) ? '一直做到了现在' : '持续做下去';
  if (/^(?:一番|いちばん)$/.test(lemma) && right && !/^(?:目|線|組)/u.test(right)) return '最';
  if (/^(?:胸|むね)$/.test(lemma) && /^(?:に)?(?:あふ|溢|響|痛)/u.test(right)) return '心中';
  if (/^(?:求める|もとめる)$/.test(lemma) && /(?:すべ|術|手段|方法)を$/u.test(left)) return '寻找';
  if (lemma === 'よく' && /^(?:流|行|遊|会|通|聞|聴|見)/u.test(right)) return '经常';
  if (lemma === 'いたい' && /と$/u.test(left)) return '想在一起';
  if (lemma === 'におい' && /の$/u.test(left)) return '气味';
  if (lemma === 'してた' && /に$/u.test(left)) return '曾当作';
  if (lemma === 'おどける' && /^(?:歌|声|顔|表情|口調|仕草)/u.test(right)) return '俏皮的';
  if (/^(?:覚める|さめる)$/.test(lemma) && /(?:眠り|夢)から$/u.test(left)) return '醒来';
  if (/^(?:重ねる|かさねる)$/.test(lemma) && /(?:歳|年)を$/u.test(left))
    return /(?:[0-9０-９二ふ]人|ふたり)/u.test(left) ? '一起度过一年又一年' : '年岁渐长';
  if (/^(?:針|はり)$/.test(lemma) && /(?:落とす|置く)$/u.test(left) && /(?:レコード|聴|聞|音楽|メロディ|曲|ターンテーブル)/u.test(nearby))
    return '唱针';
  if (/^(?:揃う|揃い|そろう)$/.test(lemma) && /^(?:始め|はじめ)/u.test(right)) return '变得一致';
  if (lemma === '道のり' && /(?:歩んで|歩いて|乗り越え|辿って)/u.test(nearby)) return '走过的这段路';
  if (/^(?:つまずく|躓く)$/.test(lemma) && /(?:夢|努力|諦め|挫折|くじけ)/u.test(nearby) &&
    !/(?:石|段差|階段|根|足)に$/u.test(left))
    return '受挫';
  if (/^(?:溺れる|おぼれる)$/.test(lemma) && /(?:君|あなた|恋|愛|夢)/u.test(line) &&
    !/(?:海|水|川|池|泳|溺死)/u.test(nearby)) return '沉醉';
  if (/^(?:居る|いる|居られた|居られる)$/.test(lemma) && /^のは/u.test(right) &&
    /(?:君|あなた|一緒|そば)/u.test(nearby)) return surface.endsWith('た') ? '能一起待着' : '还能待在一起';
  if (/^(?:浮つく|うわつく)$/.test(lemma) && /^(?:心|気持ち|気分)/u.test(right)) return '浮躁不定的';
  if (/^(?:はぐらかす|逸らす)$/.test(lemma) && /(?:話|質問|答え|会話)/u.test(nearby)) return '岔开话题';
  if (/^(?:笑う|わらう)$/.test(lemma) && /(?:人|相手|彼|彼女|友達|僕|私)を$/u.test(left)) return '取笑';
  if (/^(?:立ち上がる|立ち上がってきた)$/.test(lemma) && /(?:転ん|転ぶ|倒れ|くじけ)/u.test(nearby))
    return '重新站起来';
  if (/^(?:ひび割れ|ひび割れる)$/.test(lemma) && /^ながら/u.test(right)) return '出现裂纹';
  if (/^(?:歩む|あゆむ)$/.test(lemma) && /んできた$/u.test(surface)) return '一路走来';
  if (/^(?:長い|ながい)$/.test(lemma) && /(?:夜|日々|時間|一日)(?:は|が|の)?$/u.test(left)) return '漫长';
  if (lemma === '限り' && /[るうくぐすむぶぬ]$/u.test(left)) return '只要……就……';
  if (lemma === 'ほしい' && /[てで]$/u.test(left)) return '希望对方……';
  if (lemma === 'きみ' && /(?:卵|玉子|卵白|白身|黄身|かき混ぜ|卵黄)/u.test(line) &&
    !/^(?:を)?(?:抱|愛|想|守|信|見つけ|呼)/u.test(right)) return '蛋黄';
  if (lemma === 'こと' && /(?:琴|箏|琴柱|三味線)/u.test(line) && /^(?:を)?(?:弾|奏)/u.test(right))
    return '日本筝';
  if (lemma === 'こと' && /(?:僕|ぼく|私|君|きみ|彼|あなた|自分)の$/u.test(left)) return '与这个人有关的事';
  if (/^(?:誰も|だれも)$/u.test(lemma) && /^が/u.test(right)) return '每个人';
  if (lemma === 'もう' && /^(?:[1１一]人|ひとり)/u.test(right)) return '另一个';
  if (lemma === 'もう' && /(?:ない|なかった|ず|たくない)/u.test(right)) return '再／再也';
  if (/^(?:けむる|煙る)$/u.test(lemma) && /(?:雨|霧|霞|雪|靄)に$/u.test(left)) return '变得朦胧';
  if (/^(?:わき|脇)$/u.test(lemma) && /(?:道路|道|川|線路|入口|階段|机|椅子)$/u.test(left)) return '旁边';
  if (lemma === '奥' && /の$/u.test(left)) return '深处／里面';
  if (lemma === 'ビラ' && /(?:別荘|リゾート|プール付き|貸し)/u.test(line)) return '别墅';
  if (lemma === '波風' && /^(?:[をがはも]|もう|まだ)*(?:立|たて)/u.test(right) &&
    !/(?:海上|海面|波浪|海岸|船)/u.test(line)) return '纷争／不和';
  if (/^(?:立てる|たてる|立つ)$/u.test(lemma) && /波風[をがはも]?(?:もう|まだ)?$/u.test(left))
    return lemma === '立つ' ? '起纷争' : '挑起纷争';
  if (/^(?:歩み寄る|あゆみよる)$/.test(lemma) && /(?:気持ち|心|胸|気分)[の奥中]*(?:へ|に|まで)$/u.test(left))
    return '慢慢靠近';
  if (/^(?:刺さる|ささる)$/.test(lemma) &&
    (/(?:言葉|記憶|一言|曲|声|歌詞|思い出)が$/u.test(left) || /心に$/u.test(left))) return '触动／刺痛内心';
  if (/^(?:吹く|ふく)$/.test(lemma) && /(?:口笛|笛|ホイッスル)(?:を)?$/u.test(left)) return '吹响';
  if (/^(?:しぶき|飛沫)$/.test(lemma) && /(?:雨|水|傘|濡|ぬれ)/u.test(nearby)) return '水花';
  if (/^(?:あげる|上げる)$/.test(lemma) && /(?:しぶき|飛沫|水)(?:を)?$/u.test(left)) return '溅起';
  if (/^(?:ぬれる|濡れる)$/.test(lemma) && /(?:雨|水|雪)に$/u.test(left)) return '淋湿';
  if (/^(?:さす|差す|挿す)$/.test(lemma) && /傘[をも]?$/u.test(left)) return '撑开伞';
  if (/^(?:やさしい|優しい)$/.test(lemma) && /^(?:生|話|接|笑|言|語|微笑|応)/u.test(right)) return '温和地';
  if (/^(?:争う|あらそう)$/.test(lemma) && /(?:君|きみ|あなた|僕|ぼく|夜|初めて)/u.test(line) &&
    !/(?:勝敗|選挙|順位|領地|権利|優勝)/u.test(line)) return '争吵';
  if (/^(?:重ねる|かさねる)$/.test(lemma) && /(?:後悔|経験|失敗|練習|努力|議論)を$/u.test(left))
    return '一点点累积';
  if (/^(?:潰す|つぶす)$/.test(lemma) &&
    /(?:自分|気持ち|心|相手)[をの].{0,8}$/u.test(left)) return '压垮';
  if (/^(?:照らす|てらす)$/.test(lemma) && /(?:あなた|君|きみ|誰か|未来|道|部屋)を$/u.test(left)) return '照亮';
  if (/^(?:できる|出来る)$/.test(lemma) && /言葉に$/u.test(left)) return '说出口';
  if (/^(?:止める|とめる)$/.test(lemma) && /息を$/u.test(left)) return '屏住';
  if (/^(?:弾く|弾ける|ひく|ひける)$/u.test(lemma) &&
    /(?:ピアノ|ギター|バイオリン|ヴァイオリン|ハープ|三味線|伴奏|楽器|曲)[がをはも]?$/u.test(left))
    return /^(?:弾ける|ひける)$/u.test(lemma) ? '能弹奏' : '弹奏';
  if (/^(?:激しい|はげしい)$/u.test(lemma) && /(?:自分|自ら|君|きみ|あなた|彼|私)の$/u.test(left) &&
    /(?:感情|隠|かくせ|抑)/u.test(nearby)) return '强烈的情绪';
  if (/^(?:汚す|よごす)$/u.test(lemma) && /(?:あなた|君|きみ|彼女|彼)を$/u.test(left)) return '玷污';
  if (/^(?:朝|あさ)$/u.test(lemma) && /^が早/u.test(right)) return '天亮';
  if (/^(?:早い|はやい)$/u.test(lemma) && /朝が$/u.test(left)) return '来得早';
  if (/^(?:消える|きえる)$/.test(lemma) && /えてい?く$/u.test(surface)) return '渐渐消失';
  if (/^(?:ほう|方)$/.test(lemma) && /の$/u.test(left) && /^(?:さ|だ|です|が|を|$)/u.test(right))
    return '这一方／这一边';
  if (/^(?:する|した)$/.test(lemma) && /(?:たり|だり)も$/u.test(left)) return '也有过这种行为';
  if (/^(?:つく|付く|ついてく|ついていく)$/.test(lemma) && /いてい?く$/u.test(surface) &&
    /(?:人|ぼく|僕|君|きみ|私|誰か|話|足|歩|走|後ろ)/u.test(line)) return '跟着走';
  if (/^(?:壊れる|こわれる|壊れた)$/.test(lemma) && /^(?:僕|ぼく|私|心|世界)/u.test(right))
    return '崩坏了／崩坏的';
  return undefined;
}

function inflectedMeaning(token: string, base: string): string {
  if (/(?:なくたって|なくても)$/u.test(token)) return '即使不' + base;
  if (/(?:ても|でも)$/u.test(token)) return '即使' + base;
  if (/(?:なかった|ない|なくて|ません|ず)$/u.test(token))
    return /^(?:不|没|未|无)/u.test(base) ? base : (/られない$/u.test(token) ? '没能' : '不／没') + base;
  if (/たら$/u.test(token)) return '如果' + base;
  if (/ながら$/u.test(token)) return '一边' + base;
  if (/そう$/u.test(token)) return '似乎要' + base;
  if (/たい$/u.test(token)) return '想' + base;
  return base;
}

function grammarGloss(grammar: Grammar, token: string, base: string, left: string, right: string): string {
  const { voice, form } = grammar;
  const passive = voice === 'passive' || (voice === 'ambiguous' && /に$/u.test(left));
  const potential = voice === 'potential' || (voice === 'ambiguous' && !passive);
  const action = passive && !/^被/u.test(base) ? '被' + base
    : voice === 'causative' && !/^使/u.test(base) ? '使……' + base : base;
  if (form === 'nominal') return base === '强' ? '力量／强度' : base.replace(/(?:的|地)$/u, '');
  if (form === 'transition') return base === '看见' ? '变得看不见' : '逐渐不能' + action;
  if (form === 'negativeRequest') {
    const continuation = right && !/^(?:[、。！？!?]|よ|ね|かな|くれ|ください|と|って|そう(?:言|叫|思))/u.test(right) &&
      !right.startsWith(token) && !/を(?:[。！？!?]|$)/u.test(right);
    const verb = !continuation && base === '去' && !/[へに]$/u.test(left) ? '走' : action;
    return (continuation ? '没有' : '别') + verb;
  }
  if (form === 'negativeDesire') return '不想' + action;
  if (form === 'desire') return '想' + action;
  if (form === 'negative') {
    if (/^(?:不|没|未|无)/u.test(action)) return action;
    if (action === '看见' && /ず(?:に)?$/u.test(token)) return '看不见';
    if (action === '解开／松开') return '解不开／无法松开';
    const past = /なかった$/u.test(token);
    if (potential) return (past ? '没能' : '不能') + action;
    return (past || /ず(?:に)?$/u.test(token) ? '没' : '不') + action;
  }
  if (form === 'concessive') return '即使' + action;
  if (form === 'likely') return '似乎要' + action;
  if (form === 'excess') return action + '得太多／过度';
  if (form === 'ongoing' && /[てで]い?く$/u.test(token) &&
    !/(?:渐渐|一点点|下去|往前|继续|跟着走)/u.test(action)) return (potential ? '能继续' : '继续') + action;
  if (potential && !/^(?:能|还能|可以|能够)/u.test(action)) return '能' + action;
  return action;
}

function auxiliaryGloss(token: string, left: string): string | undefined {
  if (!/[てで]$/u.test(left)) return undefined;
  if (/^(?:しまう|しまった|しまって)$/u.test(token)) return '动作完成／已成事实';
  if (/^(?:いく|いった|く)$/u.test(token)) return '继续下去';
  if (/^(?:いる|いた|いて)$/u.test(token) && !/^(?:けして|けっして)$/u.test(left))
    return '动作持续或状态延续';
  return undefined;
}

type Option = { word: StudyWord; end: number; score: number };
// Treat a particle boundary as strong only when the adjacent grammar supports it.
const boundaryParticles = new Set(['を', 'が', 'へ', 'から']);
const stemContinuation = /^(?:ながら|続け|つづけ|始め|はじめ|終わ|おわ)/u;
const bareVerbStem = /^[ぁ-ん一-龯々]{2,}$/u;
const pronoun = /^(?:誰|だれ|誰か|だれか|どなた|僕|ぼく|僕ら|ぼくら|君|きみ|あなた|お前|私|わたし|彼|彼女|俺|おれ|自分|これ|それ|あれ)$/u;
const adverbStart = /^(?:もう|まだ|ずっと|ただ|すぐ|きっと|とても|あまり|おそらく|たぶん)/u;
const counter = /^(?<amount>[0-9０-９]+)(?<unit>人|つ|本|枚|歳|個|匹|杯|回)(?!づ)/u;
const counterGloss: Record<string, string> = {
  人: '个人', つ: '个', 本: '根／支', 枚: '张／片', 歳: '岁', 個: '个', 匹: '只', 杯: '杯', 回: '次'
};
export function offlineStudyLine(
  text: string, dictionary: OfflineLexicon, context: StudyLineContext = {}
): StudyWord[] {
  if (!jp.test(text)) return [{ text }];
  const nearby = [context.previous, text, context.next].filter(Boolean).join(' ');
  const chars = Array.from(text);
  const offset = [0];
  for (const ch of chars) offset.push(offset.at(-1)! + ch.length);
  const seed = new Map<number, string>();
  const boundaries = new Set([text.length]);
  const particleStarts: number[] = [];
  const grammarEdges = new Set<number>();
  const segments = Array.from(segmenter.segment(text));
  for (const [at, { index, segment }] of segments.entries()) {
    seed.set(index, segment);
    boundaries.add(index);
    const end = index + segment.length;
    const right = text.slice(end, end + 10).trimStart();
    const before = segments[at - 1]?.segment;
    if (boundaryParticles.has(segment) && !/^[っゃゅょぁぃぅぇぉ]/u.test(right))
      particleStarts.push(index);
    const indefinite = segment === 'も' && /^(?:誰|だれ)$/u.test(before ?? '');
    if (
      (!indefinite && /^[はがものとを]$/u.test(segment) && before && pronoun.test(before)) ||
      (/^[はがも]$/u.test(segment) && before && jp.test(before) && adverbStart.test(right)) ||
      (segment === 'に' && before && jp.test(before) && /^な(?:る|り|ら|っ)/u.test(right)) ||
      (segment === 'も' && /(?:たり|だり)$/u.test(text.slice(0, index)) && /^し(?:て|た|ない|ます)/u.test(right)) ||
      (segment === 'は' && /たく$/u.test(text.slice(0, index)) && /^ない/u.test(right)) ||
      (segment === 'の' && before && /\p{Script=Han}$/u.test(before) && /^(?:中|外|奥|底|上|下|横|隣)(?:[がはへにでをの]|$)/u.test(right))
    ) {
      grammarEdges.add(index);
      grammarEdges.add(end);
    }
    if (pronoun.test(segment) && /^[がはのもをと]/u.test(right)) grammarEdges.add(index);
    if (/^(?:この|その|あの|どの)$/u.test(segment) && /^\p{Script=Han}/u.test(right)) grammarEdges.add(end);
    if ((segment === 'よ' && /[てで]$/u.test(text.slice(0, index))) ||
      (segment === 'って' && /(?:か|ない)$/u.test(text.slice(0, index))))
      grammarEdges.add(index);
    if (segment === 'そう' && /^(?:言う|言っ|言い|言わ)/u.test(right)) grammarEdges.add(end);
  }
  const protectedEdges = [...grammarEdges].sort((a, b) => a - b);
  const memo = new Map<string, Candidate | undefined>();
  const paths: Option[] = [];
  const best = [0];
  best[chars.length] = 0;
  const charIndexes = new Map(offset.map((end, index) => [end, index]));
  for (let i = chars.length - 1; i >= 0; i--) {
    const start = offset[i];
    const left = text.slice(Math.max(0, start - 20), start).replace(/\s/g, '');
    const original = seed.get(start) || chars[i];
    const unrecognized = { text: original, note: jp.test(original) ? '词库未收录' : undefined };
    const end = charIndexes.get(start + original.length) ?? i + 1;
    let choice: Option = { word: unrecognized, end, score: best[end] - (jp.test(original) ? 4 : 0) };
    const counted = /[0-9０-９]/u.test(chars[i]) && !/[0-9０-９]/u.test(chars[i - 1] ?? '')
      ? counter.exec(text.slice(start)) : null;
    if (counted?.groups) {
      const stop = charIndexes.get(start + counted[0].length)!;
      paths[i] = { word: { text: counted[0], gloss: counted.groups.amount.normalize('NFKC') + counterGloss[counted.groups.unit] },
        end: stop, score: best[stop] + 3 * (stop - i) };
      best[i] = paths[i].score;
      continue;
    }
    // Never split the middle of an ASCII word; Japanese spans can contain mixed kanji and kana.
    if (!jp.test(chars[i])) {
      if (/^music$/i.test(original)) choice = { word: { text: original, gloss: '音乐' }, end, score: best[end] };
      best[i] = choice.score;
      paths[i] = choice;
      continue;
    }
    const internalParticle = particleStarts.find((boundary) => boundary > start);
    const protectedEdge = protectedEdges.find((boundary) => boundary > start);
    for (let j = i + 1; j <= Math.min(chars.length, i + 16) && (j === i + 1 || jp.test(chars[j - 1])); j++) {
      const stop = offset[j];
      const token = text.slice(start, offset[j]);
      const right = text.slice(stop, stop + 20).replace(/\s/g, '');
      const particle = Object.hasOwn(particles, token) ? grammarMeaning(token, left, right) : undefined;
      const auxiliary = !particle ? auxiliaryGloss(token, left) : undefined;
      const allowStem = (!right || stemContinuation.test(right)) && bareVerbStem.test(token);
      const key = allowStem ? token + '\0' : token;
      if (!particle && !auxiliary && !memo.has(key)) memo.set(key, lookup(token, dictionary, allowStem));
      const entry = particle || auxiliary ? undefined : memo.get(key);
      if (!particle && !auxiliary && !entry) continue;
      const contextual = entry && (contextMeaning(entry.lemma, left, right, text, nearby, token) ||
        (entry.lemma !== token && contextMeaning(token, left, right, text, nearby, token)));
      const base = particle || auxiliary || contextual || entry!.senses[0];
      const passive = /^(?:報われ(?:ず|なかった|ない)|笑われ(?:る|た))$/u.test(token)
        ? (token.startsWith('報') ? '没有得到回报' : '被笑话') : undefined;
      const gloss = passive || (entry?.grammar ? grammarGloss(entry.grammar, token, base, left, right)
        : entry?.inflected ? inflectedMeaning(token, base) : base);
      const note = particle || auxiliary ? '语法说明' : contextual ? '按上下文规则选义'
        : entry?.grammar && entry.senses.length <= 1 ? '按词形还原 · ' + entry.lemma : entry!.senses.length > 1
        ? `常用义 · ${entry!.lemma}；其他候选：${entry!.senses.slice(1, 4).join('、')}`
        : `词典义 · ${entry!.lemma}`;
      const questionEnding = entry?.inflected && /た$/u.test(token) && /^かい[？?！!。]*$/u.test(right);
      const score = best[j] + 3 * (j - i) - 2.4
        + (boundaries.has(start) ? .55 : 0) + (boundaries.has(stop) ? .35 : 0)
        + (contextual ? 1.35 : 0) - (entry?.inflected ? .55 : 0)
        + (entry?.grammar ? 1.8 : 0) + (auxiliary ? .5 : 0)
        + (entry?.grammar && /\p{Script=Han}/u.test(token) ? 1.1 : 0) + (questionEnding ? 4 : 0)
        + (passive ? 1.5 : 0)
        - (token === 'のに' && /^(?:おい|匂)/u.test(right) ? 4 : 0)
        - (token === 'ないと' && /じゃ$/u.test(left) ? 4 : 0)
        - (token.startsWith('にし') && /(?:た|て)$/u.test(token) && left ? 3 : 0)
        - (token === 'になって' && left ? 3 : 0)
        - (token === 'にし' && /^て/u.test(right) && left ? 3 : 0)
        - (token === 'に' && /^おい(?:で|が|を|は|$)/u.test(right) && /の$/u.test(left) ? 3 : 0)
        - (token === 'ことに' && /[たるうくすむぐぬぶ]$/u.test(left) && !/(?:驚いた|驚く|困った)$/u.test(left) ? 4 : 0)
        - (!particle && !auxiliary && protectedEdge !== undefined && stop > protectedEdge ? 8 : 0)
        - (internalParticle !== undefined && stop > internalParticle + seed.get(internalParticle)!.length ? 8 : 0)
        - (!particle && /^[\p{Script=Hiragana}\p{Script=Katakana}]$/u.test(token) ? 3 : 0);
      if (score > choice.score) choice = { word: { text: token, gloss, note }, end: j, score };
    }
    best[i] = choice.score;
    paths[i] = choice;
  }
  const result: StudyWord[] = [];
  for (let at = 0; at < chars.length;) {
    result.push(paths[at].word);
    at = paths[at].end;
  }
  return result;
}
