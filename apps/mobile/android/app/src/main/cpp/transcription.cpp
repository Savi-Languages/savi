#include <jni.h>
#include <whisper.h>
#include <ggml-cpu.h>
#include <atomic>
#include <fstream>
#include <vector>
#include <string>
#include <sstream>
#include <stdexcept>
#include <algorithm>

static std::atomic<bool> cancelled{false};
static bool shouldAbort(void*) { return cancelled.load(); }

// whisper.cpp 1.7.6 checks the public callback after encoding, but its
// scheduler doesn't forward it to the CPU backend. One encoder pass takes
// over a minute on some phones. Stop between graph nodes instead.
extern "C" enum ggml_status __real_ggml_backend_sched_graph_compute(
    ggml_backend_sched_t sched, ggml_cgraph* graph);
extern "C" enum ggml_status __wrap_ggml_backend_sched_graph_compute(
    ggml_backend_sched_t sched, ggml_cgraph* graph) {
  if (cancelled.load()) return GGML_STATUS_ABORTED;
  for (int i = 0; i < ggml_backend_sched_get_n_backends(sched); ++i) {
    auto backend = ggml_backend_sched_get_backend(sched, i);
    if (ggml_backend_is_cpu(backend)) {
      ggml_backend_cpu_set_abort_callback(backend, shouldAbort, nullptr);
    }
  }
  return __real_ggml_backend_sched_graph_compute(sched, graph);
}

static std::string text(JNIEnv* env, jstring value) {
  const char* raw=env->GetStringUTFChars(value,nullptr);
  std::string result(raw);env->ReleaseStringUTFChars(value,raw);return result;
}
static std::string quote(const std::string& value) {
  std::string out="\"";const char* hex="0123456789abcdef";
  for(unsigned char c:value) {
    if(c=='"'||c=='\\'){out+='\\';out+=c;}
    else if(c<32){out+="\\u00";out+=hex[c>>4];out+=hex[c&15];}
    else out+=c;
  }
  return out+'"';
}
extern "C" JNIEXPORT void JNICALL Java_com_savilanguages_mobile_WhisperNative_prepare(JNIEnv*,jclass) {cancelled=false;}
extern "C" JNIEXPORT void JNICALL Java_com_savilanguages_mobile_WhisperNative_cancel(JNIEnv*,jclass) {cancelled=true;}
extern "C" JNIEXPORT jbyteArray JNICALL Java_com_savilanguages_mobile_WhisperNative_run(JNIEnv* env,jclass,jstring model,jstring audio,jstring language) {
  whisper_context* context=nullptr;
  try {
    std::ifstream file(text(env,audio),std::ios::binary|std::ios::ate);
    auto size=file.tellg();
    if(size<44||size>28800044)throw std::runtime_error("Use a PCM WAV shorter than fifteen minutes");
    std::vector<unsigned char> data(static_cast<size_t>(size));file.seekg(0);file.read(reinterpret_cast<char*>(data.data()),size);
    if(!file)throw std::runtime_error("Truncated PCM WAV");
    auto u16=[&](size_t o)->uint32_t{return data[o]|uint32_t(data[o+1])<<8;};
    auto u32=[&](size_t o)->uint32_t{return u16(o)|u16(o+2)<<16;};
    auto name=[&](size_t o){return std::string(reinterpret_cast<char*>(data.data()+o),4);};
    if(name(0)!="RIFF"||name(8)!="WAVE")throw std::runtime_error("Invalid PCM WAV");
    bool format=false;size_t start=0,length=0;
    for(size_t o=12;o+8<=data.size();) {
      const size_t n=u32(o+4),p=o+8;
      if(n>data.size()-p)throw std::runtime_error("Truncated PCM WAV");
      if(name(o)=="fmt "&&n>=16)format=u16(p)==1&&u16(p+2)==1&&u32(p+4)==16000&&u16(p+14)==16;
      if(name(o)=="data"){start=p;length=n;}
      o=p+n+(n%2);
    }
    if(!format||length<3200||length%2)throw std::runtime_error("Use mono 16kHz PCM audio");
    if(cancelled)throw std::runtime_error("Transcription cancelled");
    std::vector<float> samples(length/2);
    for(size_t i=0;i<samples.size();i++)samples[i]=static_cast<int16_t>(u16(start+i*2))/32768.0f;
    whisper_log_set([](ggml_log_level,const char*,void*){},nullptr);
    auto options=whisper_context_default_params();options.use_gpu=false;
    context=whisper_init_from_file_with_params(text(env,model).c_str(),options);
    if(!context)throw std::runtime_error("Speech model could not load");
    if(cancelled)throw std::runtime_error("Transcription cancelled");
    auto params=whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
    const auto lang=text(env,language);if(whisper_lang_id(lang.c_str())<0)throw std::runtime_error("Unsupported speech language");params.language=lang.c_str();params.n_threads=2;
    params.translate=false;params.no_context=true;params.print_realtime=false;params.print_progress=false;
    params.print_timestamps=false;params.print_special=false;
    params.abort_callback=shouldAbort;
    const int status=whisper_full(context,params,samples.data(),static_cast<int>(samples.size()));
    if(cancelled)throw std::runtime_error("Transcription cancelled");
    if(status!=0)throw std::runtime_error("Local transcription failed");
    std::ostringstream out;out<<"{\"segments\":[";bool first=true;
    const auto durationMs = static_cast<int64_t>(samples.size()) * 1000 / 16000;
    for(int i=0;i<whisper_full_n_segments(context);i++) {
      auto value=whisper_full_get_segment_text(context,i);if(!value||!*value)continue;
      if(!first)out<<',';first=false;
      out<<"{\"text\":"<<quote(value)<<",\"startMs\":"<<whisper_full_get_segment_t0(context,i)*10
         <<",\"endMs\":"<<std::min<int64_t>(durationMs,whisper_full_get_segment_t1(context,i)*10)<<'}';
    }
    out<<"]}";whisper_free(context);context=nullptr;
    const auto result=out.str();auto bytes=env->NewByteArray(static_cast<jsize>(result.size()));
    env->SetByteArrayRegion(bytes,0,static_cast<jsize>(result.size()),reinterpret_cast<const jbyte*>(result.data()));return bytes;
  } catch(const std::exception& error) {
    if(context)whisper_free(context);
    env->ThrowNew(env->FindClass("java/lang/IllegalStateException"),error.what());return nullptr;
  }
}
