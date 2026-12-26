"""Arranca el motor en los Mac virtuales de GitHub como si su gráfica se presentara como lo que es. Solo para pruebas.

Debajo hay un chip M de verdad, pero la gráfica virtual dice ser anterior al M1 y ggml le retira operaciones que
todos los Mac con chip de Apple tienen. Aquí se marcan como disponibles. Lo usa homero-prueba.py.
"""

import ctypes as C
import os
import runpy
import sys

REDUCTION, MATRICES = 296, 297  # posición en ggml_metal_device_props
CONTEXT = 16 * 8  # posición de ggml_backend_device.context, tras 15 funciones y el registro
GPU = 1  # GGML_BACKEND_DEVICE_TYPE_GPU

real = C.CDLL


def load(path, *args, **kwargs):
    lib = real(path, *args, **kwargs)
    if str(path).endswith("voz.lib"):
        lib.ggml_backend_dev_by_type.restype = C.c_void_p
        lib.ggml_metal_device_get_props.restype = C.c_void_p
        lib.ggml_metal_device_get_props.argtypes = [C.c_void_p]
        props = lib.ggml_metal_device_get_props(C.c_void_p.from_address(lib.ggml_backend_dev_by_type(GPU) + CONTEXT))
        flags = (C.c_bool * 7).from_address(props + REDUCTION)
        print(
            "Capacidades que dice tener la gráfica:",
            list(flags),
            file=sys.stderr,
            flush=True,
        )
        for at in (REDUCTION, MATRICES):
            C.c_bool.from_address(props + at).value = True
    return lib


C.CDLL = load
script = os.environ["HOMERO_M1"]
sys.path[0] = os.path.dirname(script)
sys.argv[0] = script
runpy.run_path(script, run_name="__main__")
