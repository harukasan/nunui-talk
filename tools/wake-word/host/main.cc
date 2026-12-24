// Runs the firmware's wake word code (firmware/components/nunui/wake_word.cc)
// on the PC, on 16kHz mono 16-bit WAV (or raw s16le) files, fed in 512-sample
// blocks as the microphone's reader task does. For trying a model and its
// cutoff on recordings before flashing it. See ../README.md.
//
//   ./wake-host [--vad vad.json] [--gain 4] [--cutoff 0.97] model.json clip.wav...
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

#include "wake_word.h"

static std::vector<uint8_t>
slurp(const std::string &path)
{
  FILE *f = fopen(path.c_str(), "rb");
  if (!f) {
    perror(path.c_str());
    exit(1);
  }
  std::vector<uint8_t> bytes;
  uint8_t buf[4096];
  size_t n;
  while ((n = fread(buf, 1, sizeof(buf), f)) > 0) bytes.insert(bytes.end(), buf, buf + n);
  fclose(f);
  return bytes;
}

// The few manifest fields that the firmware reads (app's WakeWord.load).
static std::string
field(const std::string &json, const char *key)
{
  std::string k = std::string("\"") + key + "\"";
  size_t at = json.find(k);
  if (at == std::string::npos) return "";
  at = json.find(':', at) + 1;
  while (json[at] == ' ' || json[at] == '"') at++;
  size_t end = json.find_first_of(",\"}\n", at);
  return json.substr(at, end - at);
}

static void
load(int slot, const std::string &manifest_path, double cutoff_override)
{
  auto bytes = slurp(manifest_path);
  std::string json(bytes.begin(), bytes.end());
  std::string dir = manifest_path.substr(0, manifest_path.rfind('/') + 1);
  auto model = slurp(dir + field(json, "model"));
  double cutoff = cutoff_override > 0 ? cutoff_override : atof(field(json, "probability_cutoff").c_str());
  int window = atoi(field(json, "sliding_window_size").c_str());
  int arena = atoi(field(json, "tensor_arena_size").c_str());
  int err = WakeWord_load(slot, model.data(), model.size(), arena, (uint8_t)(cutoff * 255 + 0.5), window ? window : 5);
  if (err) {
    fprintf(stderr, "%s: failed to load (%d)\n", manifest_path.c_str(), err);
    exit(1);
  }
}

int
main(int argc, char **argv)
{
  std::string vad;
  float gain = 1.0f;
  double cutoff = 0;
  int i = 1;
  for (; i < argc && argv[i][0] == '-'; i += 2) {
    if (i + 1 >= argc) break;
    if (!strcmp(argv[i], "--vad")) vad = argv[i + 1];
    else if (!strcmp(argv[i], "--gain")) gain = atof(argv[i + 1]);
    else if (!strcmp(argv[i], "--cutoff")) cutoff = atof(argv[i + 1]);
  }
  if (i >= argc) {
    fprintf(stderr, "usage: %s [--vad vad.json] [--gain 4] [--cutoff 0.97] model.json clip.wav...\n", argv[0]);
    return 2;
  }
  load(WAKE_WORD_SLOT_WORD, argv[i++], cutoff);
  if (!vad.empty()) load(WAKE_WORD_SLOT_VAD, vad, 0);

  int heard_files = 0, files = 0;
  for (; i < argc; i++) {
    WakeWord_reset();
    auto bytes = slurp(argv[i]);
    size_t start = 0, end = bytes.size();
    if (bytes.size() > 44 && !memcmp(bytes.data(), "RIFF", 4)) {
      // Finds the data chunk of the WAV file.
      size_t at = 12;
      while (at + 8 <= bytes.size()) {
        uint32_t size = bytes[at + 4] | bytes[at + 5] << 8 | bytes[at + 6] << 16 | (uint32_t)bytes[at + 7] << 24;
        if (!memcmp(&bytes[at], "fmt ", 4)) {
          uint16_t channels = bytes[at + 10] | bytes[at + 11] << 8;
          uint32_t rate = bytes[at + 12] | bytes[at + 13] << 8 | bytes[at + 14] << 16 | (uint32_t)bytes[at + 15] << 24;
          uint16_t bits = bytes[at + 22] | bytes[at + 23] << 8;
          if (channels != 1 || rate != 16000 || bits != 16) {
            fprintf(stderr, "%s: %u channels, %uHz, %u bits; needs mono 16kHz 16-bit "
                    "(ffmpeg -i in.wav -ac 1 -ar 16000 -sample_fmt s16 out.wav)\n", argv[i], channels, rate, bits);
            exit(1);
          }
        }
        if (!memcmp(&bytes[at], "data", 4)) {
          start = at + 8;
          end = start + size < bytes.size() ? start + size : bytes.size();
          break;
        }
        // A chunk of odd size is followed by a pad byte.
        at += 8 + (size_t)size + (size & 1);
      }
      if (start == 0) {
        fprintf(stderr, "%s: no data chunk\n", argv[i]);
        exit(1);
      }
    }
    // A second of silence before the clip, as on the device the frontend has
    // been listening (its noise estimate and gain settle), and one after, as
    // the word is heard at its end.
    size_t count = (end - start) / 2;
    std::vector<int16_t> samples(16000 + count + 16000, 0);
    for (size_t k = 0; k < count; k++) {
      float x = (int16_t)(bytes[start + 2 * k] | bytes[start + 2 * k + 1] << 8) * gain;
      samples[16000 + k] = x > 32767 ? 32767 : x < -32768 ? -32768 : (int16_t)x;
    }
    for (size_t k = 0; k < samples.size(); k += 512) {
      WakeWord_feed(&samples[k], samples.size() - k < 512 ? samples.size() - k : 512);
    }
    uint32_t runs, average_us, max_us;
    WakeWord_take_stats(&runs, &average_us, &max_us);
    int heard = WakeWord_take_detections();
    files++;
    if (heard) heard_files++;
    printf("%s\theard=%d\tword=%.2f\tvoice=%.2f\n", argv[i], heard, WakeWord_take_peak(WAKE_WORD_SLOT_WORD) / 255.0,
           WakeWord_take_peak(WAKE_WORD_SLOT_VAD) / 255.0);
  }
  printf("heard in %d of %d files\n", heard_files, files);
  return 0;
}
