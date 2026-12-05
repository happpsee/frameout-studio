export const videoNodes = ['LoadVideo', 'GetVideoComponents', 'CreateVideo', 'SaveVideo'];
export function upscaleGraph(filename: string, model: string, video: boolean) {
  const loadModel = { class_type: 'UpscaleModelLoader', inputs: { model_name: model } };
  const graph = video
    ? {
        '1': { class_type: 'LoadVideo', inputs: { file: filename + ' [temp]' } },
        '2': loadModel,
        '3': { class_type: 'GetVideoComponents', inputs: { video: ['1', 0] } },
        '4': {
          class_type: 'ImageUpscaleWithModel',
          inputs: { upscale_model: ['2', 0], image: ['3', 0] },
        },
        '5': {
          class_type: 'CreateVideo',
          inputs: { images: ['4', 0], fps: ['3', 2], audio: ['3', 1] },
        },
        '6': {
          class_type: 'SaveVideo',
          inputs: {
            video: ['5', 0],
            filename_prefix: 'frameout/' + filename.replace(/\.mp4$/, ''),
            format: 'auto',
            'format.codec': 'auto',
          },
        },
      }
    : {
        '1': { class_type: 'LoadImage', inputs: { image: filename + ' [temp]' } },
        '2': loadModel,
        '3': {
          class_type: 'ImageUpscaleWithModel',
          inputs: { upscale_model: ['2', 0], image: ['1', 0] },
        },
        '4': { class_type: 'PreviewImage', inputs: { images: ['3', 0] } },
      };
  return graph;
}
