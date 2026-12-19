import { describe, expect, it } from 'vitest';
import { runTerminalCommand } from './terminal';
import { cities as fullCatalog } from '../data/cities';

const cities = [
  { id: 'chengdu', name: '成都', nameEn: 'Chengdu', province: '四川' },
  { id: 'shanghai', name: '上海', nameEn: 'Shanghai', province: '上海' },
  { id: 'hong-kong', name: '香港', nameEn: 'Hong Kong', province: '香港' },
];

describe('runTerminalCommand', () => {
  it('ignores an empty command without an action', () => {
    expect(runTerminalCommand(' \t ', cities)).toEqual({ messages: [], action: { type: 'none' } });
  });

  it('offers every supported command and states the simulation boundary', () => {
    const result = runTerminalCommand(' HELP ', cities);
    const output = result.messages.map((line) => line.text).join('\n');
    expect(output).toContain('goto <city>');
    expect(output).toContain('layers cities');
    expect(output).toContain('不连接或执行系统 Shell');
    expect(result.action.type).toBe('none');
  });

  it('reports the actual registry size and city labels', () => {
    const result = runTerminalCommand('cities', cities);
    expect(result.messages[0].text).toContain('3 个城市锚点');
    expect(result.messages[1].text).toBe('成都 / 上海 / 香港');
  });

  it.each(['goto 成都', 'goto 成都市', 'GOTO chengdu', 'goto "Chengdu"'])('resolves %s', (command) => {
    const result = runTerminalCommand(command, cities);
    expect(result.action).toEqual({ type: 'select-city', city: cities[0] });
  });

  it('supports English city names containing spaces', () => {
    expect(runTerminalCommand('goto Hong   Kong', cities).action).toEqual({
      type: 'select-city', city: cities[2],
    });
  });

  it.each([
    ['大理', '大理白族自治州'], ['香港', '香港特别行政区'], ['澳门', '澳门特别行政区'],
    ['黔西南', '黔西南布依族苗族自治州'], ['博尔塔拉', '博尔塔拉蒙古自治州'],
    ['大兴安岭', '大兴安岭地区'], ['锡林郭勒', '锡林郭勒盟'], ['花莲', '花莲县'],
    ['北京', '北京市'], ['秦皇岛', '秦皇岛市'],
  ])('resolves %s without changing its administrative label', (alias, formalName) => {
    const city = fullCatalog.find(candidate => candidate.name === formalName);
    expect(city).toBeDefined();
    for (const name of [alias, formalName]) {
      expect(runTerminalCommand(`goto ${name}`, fullCatalog).action).toEqual({ type: 'select-city', city });
    }
  });

  it('keeps a legacy city-suffixed input labelled as the formal prefecture', () => {
    expect(runTerminalCommand('goto 大理市', fullCatalog).action.type).toBe('select-city');
    const result = runTerminalCommand('goto 大理市', fullCatalog);
    expect(result.messages[0].text).toContain('大理白族自治州');
  });

  it.each(['新竹', '嘉义'])('prefers the exact city/county name and rejects ambiguous %s', (base) => {
    for (const suffix of ['市', '县']) {
      const city = fullCatalog.find(candidate => candidate.name === `${base}${suffix}`);
      expect(runTerminalCommand(`goto ${base}${suffix}`, fullCatalog).action).toEqual({ type: 'select-city', city });
    }
    const result = runTerminalCommand(`goto ${base}`, fullCatalog);
    expect(result.action.type).toBe('none');
    expect(result.messages[0].text).toContain('多个匹配');
  });

  it.each(['constructor', '__proto__', 'toString'])('treats %s as an unknown name rather than a prototype property', (input) => {
    expect(runTerminalCommand(`goto ${input}`, fullCatalog).messages[0].tone).toBe('error');
  });

  it('reports a missing or unknown city without navigating', () => {
    for (const command of ['goto', 'goto Atlantis']) {
      const result = runTerminalCommand(command, cities);
      expect(result.messages[0].tone).toBe('error');
      expect(result.action.type).toBe('none');
    }
  });

  it('returns only a toggle action for layers cities', () => {
    expect(runTerminalCommand('layers CITIES', cities).action).toEqual({ type: 'toggle-cities' });
    expect(runTerminalCommand('layers borders', cities).messages[0].tone).toBe('error');
  });

  it('returns independent reset and clear actions', () => {
    expect(runTerminalCommand('reset', cities).action).toEqual({ type: 'reset' });
    expect(runTerminalCommand('clear', cities)).toEqual({ messages: [], action: { type: 'clear' } });
  });

  it('does not allow unsupported arguments', () => {
    for (const command of ['help now', 'cities extra', 'clear all', 'reset now']) {
      const result = runTerminalCommand(command, cities);
      expect(result.action.type).toBe('none');
      expect(result.messages[0].tone).toBe('error');
    }
  });

  it('treats shell-looking text as data, never a system action', () => {
    const result = runTerminalCommand('rm -rf /; echo unsafe', cities);
    expect(result.action.type).toBe('none');
    expect(result.messages[0].tone).toBe('error');
  });

  it('does not mutate the supplied registry', () => {
    const frozenCities = Object.freeze(cities.map((city) => Object.freeze({ ...city })));
    expect(runTerminalCommand('goto 成都', frozenCities).action.type).toBe('select-city');
    expect(runTerminalCommand('cities', frozenCities).action.type).toBe('none');
  });
});
