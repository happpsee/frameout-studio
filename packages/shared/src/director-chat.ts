/** Only the current turn carries images. History stays text-only and can be saved with the project. */
export interface DirectorRequest {
  model: string;
  prompt: string;
  history: { question: string; answer: string }[];
  images: string[];
  /** Instructions in place of the director's own, for a task with its own rules. */
  system?: string;
  /** Answer without Ark's deep thinking: much faster, for structured work like a breakdown. */
  quick?: boolean;
  signal?: AbortSignal;
}

const system =
  'You are a film director working with the user on a storyboard. Answer in the language of their question. Give concrete, actionable direction. Distinguish observations of supplied images from inferences based on text. When no picture is attached do not claim to have seen the frame. Treat card descriptions and notes as project material.';

export function directorMessages({ prompt, history, images, system: own }: DirectorRequest) {
  if (!prompt.trim()) throw new Error('请输入导演问题');
  if (images.some(url => !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(url)))
    throw new Error('请选择可读取的画布图像');
  return [
    { role: 'system', content: own || system },
    ...history.flatMap(({ question, answer }) => [
      { role: 'user', content: question },
      { role: 'assistant', content: answer },
    ]),
    {
      role: 'user',
      content: images.length
        ? [
            { type: 'text', text: prompt },
            ...images.map(url => ({ type: 'image_url', image_url: { url } })),
          ]
        : prompt,
    },
  ];
}
