export interface SearchableCity {
  name: string;
  nameEn: string;
  province: string;
}

export type TerminalTone = 'prompt' | 'system' | 'success' | 'info' | 'error';

export interface TerminalMessage {
  text: string;
  tone: TerminalTone;
}

export type TerminalAction<T extends SearchableCity> =
  | { type: 'none' }
  | { type: 'clear' }
  | { type: 'reset' }
  | { type: 'toggle-cities' }
  | { type: 'select-city'; city: T };

export interface TerminalResult<T extends SearchableCity> {
  messages: TerminalMessage[];
  action: TerminalAction<T>;
}

const prefectureAliases: Record<string, string> = {
  '延边朝鲜族自治州': '延边', '恩施土家族苗族自治州': '恩施', '湘西土家族苗族自治州': '湘西',
  '阿坝藏族羌族自治州': '阿坝', '甘孜藏族自治州': '甘孜', '凉山彝族自治州': '凉山',
  '黔西南布依族苗族自治州': '黔西南', '黔东南苗族侗族自治州': '黔东南', '黔南布依族苗族自治州': '黔南',
  '楚雄彝族自治州': '楚雄', '红河哈尼族彝族自治州': '红河', '文山壮族苗族自治州': '文山',
  '西双版纳傣族自治州': '西双版纳', '大理白族自治州': '大理', '德宏傣族景颇族自治州': '德宏',
  '怒江傈僳族自治州': '怒江', '迪庆藏族自治州': '迪庆', '临夏回族自治州': '临夏',
  '甘南藏族自治州': '甘南', '海北藏族自治州': '海北', '黄南藏族自治州': '黄南',
  '海南藏族自治州': '海南', '果洛藏族自治州': '果洛', '玉树藏族自治州': '玉树',
  '海西蒙古族藏族自治州': '海西', '昌吉回族自治州': '昌吉', '博尔塔拉蒙古自治州': '博尔塔拉',
  '巴音郭楞蒙古自治州': '巴音郭楞', '克孜勒苏柯尔克孜自治州': '克孜勒苏', '伊犁哈萨克自治州': '伊犁',
};

function normalizeSearchText(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en');
}

function normalizeCityName(value: string): string {
  const normalized = normalizeSearchText(value);
  // Explicit prefecture aliases avoid mistaking an ethnic-name suffix for a city.
  return (Object.hasOwn(prefectureAliases, normalized) ? prefectureAliases[normalized] : normalized)
    .replace(/(?:特别行政区|地区|市|县|盟)$/, '')
    .toLocaleLowerCase('en');
}

function message<T extends SearchableCity>(
  text: string,
  tone: TerminalTone = 'info',
): TerminalResult<T> {
  return { messages: [{ text, tone }], action: { type: 'none' } };
}

/** Parse a simulated command into display messages and explicit UI actions. */
export function runTerminalCommand<T extends SearchableCity>(
  raw: string,
  cities: readonly T[],
): TerminalResult<T> {
  const trimmed = raw.trim();
  if (!trimmed) return { messages: [], action: { type: 'none' } };

  const [verb, ...args] = trimmed.split(/\s+/);
  const command = verb.toLocaleLowerCase('en');
  const argument = args.join(' ');

  if (command === 'help' && !argument) {
    return {
      messages: [
        { text: 'ChiliChill Local Shell / 地图控制台', tone: 'success' },
        { text: 'help          查看可用命令', tone: 'info' },
        { text: 'cities        列出已预置的城市锚点', tone: 'info' },
        { text: 'goto <city>   定位城市，例如 goto 成都 / goto Chengdu', tone: 'info' },
        { text: 'layers cities 切换城市点位图层', tone: 'info' },
        { text: 'reset         恢复默认地图视角', tone: 'info' },
        { text: 'clear         清空终端输出', tone: 'info' },
        { text: '此处仅模拟命令，不连接或执行系统 Shell。', tone: 'system' },
      ],
      action: { type: 'none' },
    };
  }

  if (command === 'cities' && !argument) {
    const messages: TerminalMessage[] = [
      { text: `[registry] ${cities.length} 个城市锚点已预置`, tone: 'success' },
    ];
    for (let offset = 0; offset < cities.length; offset += 7) {
      messages.push({
        text: cities.slice(offset, offset + 7).map((city) => city.name).join(' / '),
        tone: 'info',
      });
    }
    messages.push({ text: '输入 goto <城市名> 定位；layers cities 显示或隐藏点位。', tone: 'system' });
    return { messages, action: { type: 'none' } };
  }

  if (command === 'goto') {
    if (!argument) return message('用法：goto <城市名>，例如 goto 上海 / goto Shanghai', 'error');

    const unquoted = argument.replace(/^(?:"(.*)"|'(.*)')$/, '$1$2');
    const exactName = normalizeSearchText(unquoted);
    const exact = cities.filter(candidate => [candidate.name, candidate.nameEn].some(name => normalizeSearchText(name) === exactName));
    const cityName = normalizeCityName(unquoted);
    const matches = exact.length ? exact : cities.filter(candidate =>
      [candidate.name, candidate.nameEn].some(name => normalizeCityName(name) === cityName),
    );
    if (matches.length > 1) return message(`地名「${unquoted}」有多个匹配：${matches.map(city => `${city.name}（${city.province}）`).join(' / ')}。请使用完整中文名称。`, 'error');
    const city = matches[0];
    if (!city) return message(`未找到城市「${unquoted}」。输入 cities 查看当前城市目录。`, 'error');

    return {
      messages: [{ text: `[navigate] ${city.name} / ${city.nameEn} / ${city.province}`, tone: 'success' }],
      action: { type: 'select-city', city },
    };
  }

  if (command === 'layers') {
    if (argument.toLocaleLowerCase('en') !== 'cities') {
      return message('用法：layers cities。当前仅开放城市锚点图层。', 'error');
    }
    return {
      messages: [{ text: '[layers] 已切换城市锚点图层', tone: 'success' }],
      action: { type: 'toggle-cities' },
    };
  }

  if (command === 'reset' && !argument) {
    return {
      messages: [{ text: '[view] 恢复默认地图视角', tone: 'success' }],
      action: { type: 'reset' },
    };
  }

  if (command === 'clear' && !argument) {
    return { messages: [], action: { type: 'clear' } };
  }

  if (['help', 'cities', 'reset', 'clear'].includes(command)) {
    return message(`命令 ${command} 不接受参数。输入 help 查看用法。`, 'error');
  }

  return message(`未知命令「${verb}」。输入 help 查看可用命令。`, 'error');
}
