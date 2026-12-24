# nunui_kiite

A [microWakeWord](https://github.com/kahrendt/microWakeWord) model that hears 「ぬぬい、きいて」. `nunui_kiite.tflite` and `nunui_kiite.json` are released under the [Creative Commons Attribution-NonCommercial 4.0 International License (CC BY-NC 4.0)](https://creativecommons.org/licenses/by-nc/4.0/). Credit it as "nunui_kiite wake word model, nunui-talk".

It was trained with `tools/wake-word/` (`train.py --public`; see its README) from the sounds below. None of the audio is in this repository.

| Sounds | Used as | License |
| --- | --- | --- |
| [MUSAN](https://www.openslr.org/17/) (David Snyder, Guoguo Chen and Daniel Povey, "MUSAN: A Music, Speech, and Noise Corpus", 2015) | background noise and music, and speech, noise and music the model must not wake on | CC BY 4.0; the LICENSE file of each folder of the corpus credits its recordings |
| [FLEURS](https://huggingface.co/datasets/google/fleurs), Japanese (Google) | speech the model must not wake on | CC BY 4.0 |
| [Common Voice](https://commonvoice.mozilla.org/) Scripted Speech, Japanese (Mozilla) | speech the model must not wake on | CC0-1.0 |
| Speech synthesized for this model with the Gemini API and the OpenAI API | the phrase, and phrases that sound like it | made for this model |
| Recordings made with the nunui's own microphone | the phrase, phrases that sound like it, and the room | made for this model |

The training code is microWakeWord by Kevin Ahrendt (Apache-2.0).
