// A Node-API addon with no dependencies.
//
// external(size): an ArrayBuffer over malloc'd memory that its finalizer frees.
// napi-rs builds a Uint8Array from a Rust String or Vec the same way, through
// napi_create_external_arraybuffer.
//
// abort(): calls the C runtime abort(), as a failed libuv assert() does. Used to
// check that crash dumps are written.
#include <node_api.h>
#include <stdint.h>
#include <stdlib.h>

static void finalize(napi_env env, void* data, void* hint) {
  (void)env;
  (void)hint;
  free(data);
}

static napi_value external(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  uint32_t size = 64;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc > 0) {
    napi_get_value_uint32(env, argv[0], &size);
  }
  void* data = malloc(size > 0 ? size : 1);
  napi_value result;
  if (data == NULL ||
      napi_create_external_arraybuffer(env, data, size, finalize, NULL, &result) != napi_ok) {
    free(data);
    napi_throw_error(env, NULL, "napi_create_external_arraybuffer failed");
    return NULL;
  }
  return result;
}

static napi_value call_abort(napi_env env, napi_callback_info info) {
  (void)env;
  (void)info;
  abort();
  return NULL;
}

NAPI_MODULE_INIT() {
  napi_value fn;
  napi_create_function(env, "external", NAPI_AUTO_LENGTH, external, NULL, &fn);
  napi_set_named_property(env, exports, "external", fn);
  napi_create_function(env, "abort", NAPI_AUTO_LENGTH, call_abort, NULL, &fn);
  napi_set_named_property(env, exports, "abort", fn);
  return exports;
}
