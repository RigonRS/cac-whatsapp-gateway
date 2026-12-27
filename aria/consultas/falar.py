# -*- coding: utf-8 -*-
# ============================================================
# VOZ DA ARIA (reserva do Azure): Francisca pelo edge-tts. Fica ligado, responde ao voz.js.
# Entrada: {"id": "x", "texto": "..."}  (uma linha por frase)
# Saída:   {"id": "x", "a": "<mp3 em base64>"} várias vezes e, no final, {"id": "x", "fim": 1}
# ============================================================
import asyncio
import base64
import json
import sys

import edge_tts

VOZ = "pt-BR-FranciscaNeural"
AO_MESMO_TEMPO = 3


def mandar(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


async def falar(p, vaga):
    async with vaga:
        pid = p.get("id")
        for tentativa in (1, 2):
            mandou = False
            try:
                async for c in edge_tts.Communicate(p.get("texto") or "", VOZ).stream():
                    if c.get("type") == "audio" and c.get("data"):
                        mandou = True
                        mandar({"id": pid, "a": base64.b64encode(c["data"]).decode("ascii")})
                mandar({"id": pid, "fim": 1})
                return
            except Exception as e:
                if mandou or tentativa == 2:  # já tocou um pedaço: repetir duplicaria a fala
                    mandar({"id": pid, "erro": f"{type(e).__name__}: {e}"[:200]})
                    return


async def main():
    laco = asyncio.get_running_loop()
    vaga = asyncio.Semaphore(AO_MESMO_TEMPO)
    tarefas = set()
    while True:
        linha = await laco.run_in_executor(None, sys.stdin.buffer.readline)
        if not linha:
            break
        try:
            p = json.loads(linha)
        except ValueError:
            continue
        t = asyncio.create_task(falar(p, vaga))
        tarefas.add(t)
        t.add_done_callback(tarefas.discard)
    if tarefas:
        await asyncio.gather(*tarefas)


asyncio.run(main())
