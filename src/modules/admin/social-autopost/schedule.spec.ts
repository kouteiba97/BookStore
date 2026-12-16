import {
  addDays,
  algeriaDate,
  algeriaToUtc,
  DEFAULT_CALENDAR,
  dayKind,
  inRange,
  pairsForDay,
  parseCalendar,
  slotsForDay,
  weekday,
  type SocialCalendar,
} from './schedule';

const EMPTY: SocialCalendar = { ramadan: [], examDays: [], quietDays: [], peakSeasons: [] };
const times = (date: string, p: 'facebook' | 'instagram', cal = EMPTY) => slotsForDay(date, p, cal).map((s) => s.time);

describe('Algeria time', () => {
  it('is UTC+1 all year', () => {
    expect(algeriaToUtc('2026-07-01', '20:30').toISOString()).toBe('2026-07-01T19:30:00.000Z');
    expect(algeriaToUtc('2026-12-01', '20:30').toISOString()).toBe('2026-12-01T19:30:00.000Z');
    // 23:30 UTC is already the next day in Algeria.
    expect(algeriaDate(new Date('2026-11-15T23:30:00Z'))).toBe('2026-11-16');
  });

  it('counts days and weekdays', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(weekday('2026-11-20')).toBe(5); // Friday
  });
});

describe('ranges', () => {
  it('handles yearly ranges that wrap over new year', () => {
    const winter = { from: '12-17', to: '01-03' };
    expect(inRange('2026-12-20', winter)).toBe(true);
    expect(inRange('2027-01-02', winter)).toBe(true);
    expect(inRange('2027-01-04', winter)).toBe(false);
  });
});

describe('slots', () => {
  it('normal weekday: three pairs, Instagram after Facebook', () => {
    expect(times('2026-11-17', 'facebook')).toEqual(['13:00', '18:30', '20:30']); // Tuesday
    expect(times('2026-11-17', 'instagram')).toEqual(['13:15', '18:45', '21:15']);
  });

  it('Saturday starts late morning', () => {
    expect(times('2026-11-21', 'facebook')).toEqual(['11:00', '17:00', '20:30']);
    expect(times('2026-11-21', 'instagram')).toEqual(['11:15', '17:15', '21:15']);
  });

  it('summer moves evening slots one hour later, not the midday one', () => {
    expect(times('2026-07-14', 'facebook')).toEqual(['13:00', '19:30', '21:30']);
    expect(times('2026-07-14', 'instagram')).toEqual(['13:15', '19:45', '22:15']);
    expect(times('2026-07-18', 'facebook')[0]).toBe('11:00'); // Saturday morning unchanged
  });

  it('never posts during Friday prayer, even in a busy season', () => {
    const cal = { ...EMPTY, peakSeasons: [{ from: '11-01', to: '11-30' }] };
    for (const p of ['facebook', 'instagram'] as const) {
      const friday = times('2026-11-20', p, cal);
      expect(friday).toHaveLength(4);
      for (const t of friday) expect(t < '12:00' || t >= '14:30').toBe(true);
    }
    expect(times('2026-11-20', 'facebook')).toEqual(['10:00', '18:30', '20:30']);
  });

  it('busy season adds a fourth pair, in time order', () => {
    const cal = { ...EMPTY, peakSeasons: [{ from: '11-01', to: '11-30' }] };
    expect(times('2026-11-17', 'facebook', cal)).toEqual(['10:30', '13:00', '18:30', '20:30']);
    expect(times('2026-11-17', 'instagram', cal)).toEqual(['10:45', '13:15', '18:45', '21:15']);
  });

  it('Ramadan: 17:00 and after Taraweeh, nothing at iftar', () => {
    const fb = times('2027-02-15', 'facebook', DEFAULT_CALENDAR);
    expect(fb).toEqual(['17:00', '22:00']);
    expect(times('2027-02-15', 'instagram', DEFAULT_CALENDAR)).toEqual(['17:15', '22:30']);
    for (const t of fb) expect(t < '18:00' || t >= '20:30').toBe(true);
  });

  it('exam days are evening only; quiet days have nothing', () => {
    expect(dayKind('2027-05-10', DEFAULT_CALENDAR)).toBe('exam');
    expect(times('2027-05-10', 'facebook', DEFAULT_CALENDAR)).toEqual(['21:00']);
    expect(times('2027-03-10', 'facebook', DEFAULT_CALENDAR)).toEqual([]);
  });

  it('pairs line up Facebook and Instagram, Instagram never first', () => {
    const days = ['2026-11-17', '2026-11-20', '2026-11-21', '2026-07-14', '2027-02-15', '2027-05-10', '2026-12-20'];
    for (const d of days) {
      const fb = slotsForDay(d, 'facebook', DEFAULT_CALENDAR);
      const pairs = pairsForDay(d, DEFAULT_CALENDAR);
      expect(pairs).toHaveLength(fb.length);
      for (const p of pairs) expect(p.instagram.at.getTime()).toBeGreaterThan(p.facebook.at.getTime());
    }
  });
});

describe('parseCalendar', () => {
  it('accepts a good calendar', () => {
    const { calendar, errors } = parseCalendar(DEFAULT_CALENDAR);
    expect(errors).toEqual([]);
    expect(calendar).toEqual(DEFAULT_CALENDAR);
  });

  it('reports bad dates instead of storing them', () => {
    const { errors } = parseCalendar({
      ramadan: [{ from: '2027-03-09', to: '2027-02-08' }],
      examDays: ['2027-02-30', 'tomorrow'],
      peakSeasons: [{ from: '2027-01-01', to: '01-05' }],
    });
    expect(errors).toHaveLength(4);
  });
});
