import { expect, it } from 'vitest';
import { episodesFrom, paragraphsOf, planByLength, validStarts } from './book-plan';

const book = [
  '第一章 雨夜',
  '码头上只有一盏路灯，雨下得很大。',
  '小林：“周叔，他们来了！”',
  '老周把烟按灭，站起身。',
  '第二章 追',
  '两个人从仓库后门跑出去，身后是手电的光。',
  '老周：“往左，别回头。”',
].join('\n\n');

it('splits a book into episodes without changing or losing a line', () => {
  const paragraphs = paragraphsOf(book);
  const episodes = planByLength(paragraphs, 20);
  expect(episodes.map(item => item.title)).toEqual(['第一章 雨夜', '第二章 追']);
  // Every line, in order, word for word.
  expect(episodes.map(item => item.text).join('\n')).toBe(paragraphs.join('\n'));
  expect(episodes[0].text.split('\n')[2]).toBe('小林：“周叔，他们来了！”');
});

it('takes the director’s plan only when its starts make sense', () => {
  expect(
    validStarts(
      [
        { start: 0, title: '雨夜' },
        { start: 4, title: '追' },
      ],
      7,
    ),
  ).toHaveLength(2);
  for (const bad of [
    [{ start: 1 }],
    [{ start: 0 }, { start: 0 }],
    [{ start: 0 }, { start: 9 }],
    'x',
  ])
    expect(validStarts(bad, 7)).toBeNull();
  const two = episodesFrom(paragraphsOf(book), [
    { start: 0, title: '雨夜' },
    { start: 4, title: '追' },
  ]);
  expect(two[1].text.startsWith('第二章 追')).toBe(true);
});
