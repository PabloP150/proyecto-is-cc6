# Pruebas

**En una frase:** cómo correr las cuatro suites de TaskMate (API, frontend, servicio Python del chat y base de datos), el lint y el build, y dónde vive cada prueba.

```mermaid
flowchart LR
    subgraph SIN["Sin servicios: todo simulado"]
        API["API · Jest 30<br/>1402 en 58 suites"]
        FE["Frontend · CRA<br/>519 en 48 suites"]
        PY["Servicio Python del chat · pytest<br/>243"]
    end
    subgraph CON["Con un SQL Server desechable"]
        DB["BD · Jest<br/>134 en 12 suites"]
    end
    SIN --> T(["Total: 2298 pruebas"])
    CON --> T
    LINT["ESLint: 0 problemas"]
    BUILD["npm run build"]
```

## Qué hace
- Tres suites corren sin BD, sin GitHub, sin Ollama, sin Groq y sin el servidor de IA local: usan dobles de prueba.
- La suite de BD corre migraciones arriba y abajo contra un SQL Server **desechable**, nunca contra `taskmate-sql`.
- Resultado al 7 dic 2026, con la revisión módulo por módulo, lo que quedó «visto y sin cambiar» y lo que falló al probar GitHub con `taskmate-fase4-demo` ya corregido (`fix/e2e-module-findings`): **2298 pruebas en verde, 0 fallando**. Antes de lo de GitHub eran 2273, y antes de las cinco correcciones de lo visto, 2239. Con las recomendaciones de Analytics guardadas (`fix/analytics-keep-ai-answers`) eran 2193. El 26 nov, con las correcciones del chat, eran 2163. Al fusionar `test/e2e` con los arreglos de `fix/christian-bugs` eran 2091; el 25 nov, 2087; al 5 nov, 1960 (1246 + 423 + 177 + 114); al cerrar la Fase 3, 1353.
- Las 131 de más (saldo neto frente al 5 nov) son de la línea de Christian: monitoreo de Vercel, archivos por tarea, IA sobre el código, chat con modelo local y streaming, selector de grupo del navbar y CORS en la red local. 4 de ellas (2 de API y 2 de BD) llegaron el 26 nov con los arreglos del webhook de Vercel y de la revisión de PR. Las 72 de las correcciones del chat del 26 nov (API 31, frontend 10, Python 28 y BD 3) se suman aparte.
- La suite de BD de esta línea se corrió por primera vez el 26 nov, contra un SQL Server desechable: las 117 del 25 nov salían de contar las pruebas en el código; con las 2 nuevas, 119, y con las 3 del chat, 122.

## Cómo funciona

| Capa | Comando | Resultado al 7 dic 2026 |
|---|---|---|
| API (Jest 30 + supertest) | `cd taskmate-api && npm test` | **1402/1402**, 58 suites |
| Frontend (Jest de react-scripts + Testing Library) | `CI=true npm test -- --watchAll=false` (desde la raíz) | **519/519**, 48 suites |
| Servicio Python del chat (pytest) | `cd taskmate-api/mcp && ./venv/bin/python -m pytest` | **243/243** |
| BD real | `cd taskmate-api && TEST_DB_ENV_FILE="$HOME/taskmate-testdb.env" npm run test:db` | **134/134**, 12 suites (nuevas el 7 dic: `localDates.dbtest.js`, que los días no se corren, y `milestoneTaskSync.dbtest.js`, que un hito importado y su tarea comparten el %) |
| Lint | `npx eslint src --ext .js,.jsx` (desde la raíz) | **0 problemas**. El 25 nov daba 1 error en `NavGroupSelector.test.jsx` (`testing-library/render-result-naming-convention`), corregido el 26 nov desestructurando el resultado de `renderSelector` |
| Build | `npm run build` (desde la raíz) | Compilaba al 5 nov; no se volvió a medir el 25 nov |

- pytest necesita el venv con `requirements-dev.txt` ([primer arranque, paso 3](primer-arranque.md)). `scripts/local-up.sh` instala solo `requirements.txt`, sin las dependencias de prueba.
- De las 1402 de la API, 10 no comprueban nada sin `NODE_ENV=integration-test`: las 5 de `performance.test.js` y las 5 de `integration/analytics-integration.test.js`. `npm run test:performance` activa las de rendimiento y necesita un SQL Server real.
- La API escucha en `127.0.0.1` durante las pruebas (`tests/setup/loopbackSupertest.js`). Antes supertest escuchaba en todas las interfaces y llamaba a `127.0.0.1`: si otro programa de la Mac (Docker, un servidor de LLM local, el editor) tenía ese mismo puerto en `127.0.0.1`, la petición le llegaba a él, y una prueba al azar fallaba con 404 o «socket hang up» más o menos una vez de cada cinco corridas. Con el cambio, 20 corridas seguidas en verde.
- `npm test -- --coverage` deja el reporte en `taskmate-api/coverage/`, que `.gitignore` no ignora: no lo subas.
- Las 89 funciones de prueba del servidor de IA local (repo aparte de Christian, `taskmate-ai-server`) no entran en estas cifras y no se corrieron.

**Correr solo una parte:**
```bash
cd taskmate-api && npm test -- tests/github                 # una carpeta (o un patrón: npm test -- UserSession)
CI=true npm test -- --watchAll=false src/components/github  # frontend, desde la raíz
cd taskmate-api/mcp && ./venv/bin/python -m pytest tests/test_server.py
```

**Suite de BD, en tres pasos** (comandos completos en [SQL Server en Docker, §6](base-de-datos-docker.md#6-bd-desechable-para-pruebas)):
1. Construir `taskmate-sql:test` y crear el contenedor `taskmate-sql-test` en `127.0.0.1:14333`, con contraseñas propias.
2. Guardar las `TEST_DB_*` en un archivo **fuera del repositorio** (`chmod 600`) y pasarlo con `TEST_DB_ENV_FILE`.
3. Correr `npm run test:db` y después borrar el contenedor y la imagen de prueba.

La conexión sale solo de `TEST_DB_*` (nunca de `DB_*` ni de la `.env`). Si falta alguna obligatoria, no corre nada.

## Dónde están las pruebas

| Capa | Carpeta | Qué cubre |
|---|---|---|
| API | `taskmate-api/tests/*.test.js` (18 suites) | Servicios y modelos: analytics y su historial de la IA (`insightsHistory`), LLMService, sesiones del chat (streaming por petición y contexto del proyecto elegido), ProjectService, hub `/events` y las fechas que se escriben en SQL Server (`localDates`) |
| API | `taskmate-api/tests/api/` (9) | La app Express con supertest: JWT, acceso por grupo, validación, límites, WebSockets |
| API | `taskmate-api/tests/github/` (20) | Fases 3 y 4 con un GitHub falso: App, instalación, ramas, webhooks, pipeline, Actions y deploys; archivos de la tarea (`taskFileService`) |
| API | `taskmate-api/tests/deploy/` (3) | Monitoreo de Vercel: firma HMAC-SHA1, traducción de eventos y webhook `POST /api/deploy/webhook/vercel` |
| API | `taskmate-api/tests/aiServer/` (3) | IA sobre el código: cliente del servidor de IA local, auditar, generar pruebas y revisión de PR |
| API | `taskmate-api/tests/middleware/` (1) | CORS con `ALLOW_LAN_ORIGINS` (red local) |
| API | `taskmate-api/tests/integration/` (1) · `tests/db/transaction.test.js` (1) | Integración de analytics (solo con `NODE_ENV=integration-test`) y `withTransaction` sin BD |
| BD | `taskmate-api/tests/db/*.dbtest.js` (11) | Migraciones 001–011 y triggers, transacciones, tareas, grupos, proyecto, analytics, Unicode, GitHub, CI/CD, `AiReviews` y fechas en hora de Guatemala (`localDates`) |
| Frontend | `src/__tests__/` (4) | Rutas de `App.js` (`/github`, rutas desconocidas y las 5 pruebas de `/register`, `/flow` y `/create-group`) y guardas estáticas del código |
| Frontend | `src/components/__tests__/` (17) | Tareas (también las confirmaciones), grupos (`GroupsViewActions`), chat (también streaming y los modos de proyecto, `ChatPageProjects`), analytics y su historial de la IA, hitos (fechas y borrado múltiple: `MilestoneDates`, `FlowDelete`), límites de formularios, grupo activo, selector de grupo del navbar (`NavGroupSelector`) y nombres accesibles (`AccessibleControls`) |
| Frontend | `src/components/github/__tests__/` (10) · `github/cicd/__tests__/` (5) | Página GitHub, explorador, ramas, plan del repositorio, grupo del chat (`ChatProjectInfo`), panel «AI on the branch» (`TaskAiPanel`) y pestaña CI/CD |
| Frontend | `src/api/`, `src/hooks/`, `src/components/realtime/`, `src/components/ui/`, `src/utils/` (`__tests__/`: 1, 1, 1, 3, 1) | Cliente HTTP, `useWebSocket`, avisos en vivo, componentes del design system y fechas de calendario (`utils/dates`) |
| Servicio Python del chat | `taskmate-api/mcp/tests/` (8 archivos) | Servidor `/ws` (también streaming), orquestador, agentes de analytics, repositorio y pipeline, proveedor Ollama, el modelo local (`test_local_provider`), cliente de Groq, el respaldo y conocimiento del servidor de IA local (`test_knowledge`) |

**Qué cubren los archivos nuevos (línea de Christian):**

| Archivo | Pruebas | Qué comprueba |
|---|---|---|
| `tests/deploy/deploySignature.test.js` | 8 | Firma de Vercel en `x-vercel-signature`: HMAC-SHA1 en hex sin prefijo; rechaza cuerpo alterado, otro secreto, cabecera ausente o mal formada, falta de secreto y una firma SHA-256 |
| `tests/deploy/vercelEvents.test.js` | 11 | Qué evento es de despliegue y cómo se traduce a una fila: estado, error, producción o preview, SHA inválido, sin metadatos de git |
| `tests/deploy/deployWebhookHandler.test.js` | 14 | El webhook con supertest: `processed`, `duplicate`, `ignored`, `failed`, 401 sin firma, 400 sin JSON, 500 (y no una petición colgada) si la BD falla al reclamar la entrega; la regresión del montaje `(req, res, next)`; y, desde el 7 dic, que publica `vercel_deployment` al grupo (no en un reintento atrasado ni sin proyecto vinculado) |
| `tests/aiServer/client.test.js` | 8 | URL `/commands/<name>`, cabecera `x-ai-server-secret` y cómo cada error HTTP se vuelve un código `AI_SERVER_*` |
| `tests/aiServer/taskAi.test.js` | 7 | Auditar, generar pruebas y revisar a mano: base del diff, `TASK_NO_BRANCH`, `NOTHING_TO_REVIEW`, `AI_ANALYSIS_DISABLED`, `NO_OPEN_PR` |
| `tests/aiServer/prReview.test.js` | 11 | Revisión publicada como COMMENT, una por commit, reintento sin comentarios ante un 422, `no_permission` sin *Pull requests: write*, `AI_SERVER_DISABLED` sin reclamar el commit si falta `AI_SERVER_URL`, y qué PR del webhook se revisan |
| `tests/github/taskFileService.test.js` | 6 | Guardar la lista de archivos del PR de una tarea sin lanzar errores |
| `tests/middleware/cors.test.js` | 2 | Orígenes aceptados con y sin `ALLOW_LAN_ORIGINS` |
| `tests/db/aiReview.dbtest.js` | 5 | `AiReviews` (011): una revisión por tarea y commit, Unicode y los CHECK; una `failed` o una `pending` de más de 15 min se reclaman de nuevo, una `done` no |
| `src/components/__tests__/ChatPageStreaming.test.jsx` | 6 | Una burbuja por petición que crece con los trozos y la respuesta final que la reemplaza |
| `src/components/__tests__/NavGroupSelector.test.jsx` | 2 | Cambiar de grupo desde el navbar y pedir uno si no hay |
| `src/components/github/__tests__/ChatProjectInfo.test.jsx` | 3 | El chat muestra el grupo del navbar y su repositorio, o «No repository» |
| `src/components/github/__tests__/TaskAiPanel.test.jsx` | 6 | «Audit», «Generate tests» y «Review PR» (solo con PR abierto); sin consentimiento no aparece «Audit»; error del servidor; aviso de «Pull requests: write» |
| `mcp/tests/test_local_provider.py` | 9 | Proveedor Ollama con `httpx.MockTransport`: opciones, JSON, streaming, 404 con «ollama pull» y Ollama caído |
| `mcp/tests/test_knowledge.py` | 7 | Búsqueda en el servidor de IA local: desactivada sin URL, filtro por similitud, errores silenciados y cabecera del secreto |

Además crecieron `UserSession.test.js` (67 → 78: streaming y chat con el proyecto elegido), `test_orchestrator.py` (32 → 47) y `test_server.py` (26 → 28). `ChatProjectSelector` se borró junto con su prueba.

Con las correcciones del chat del 26 nov llegó `src/components/__tests__/ChatPageProjects.test.jsx` (10: los modos «New project», grupo sin usar y grupo con datos, y una conversación por proyecto) y crecieron `UserSession.test.js` (78 → 99), `ProjectService.test.js` (+10, `fillEmptyGroupFromPlan`), `tests/db/project.dbtest.js` (+3), `test_orchestrator.py` (47 → 73) y `test_local_provider.py` (9 → 11, `repeat_penalty`).

Con la revisión módulo por módulo del 7 dic llegaron `tests/localDates.test.js` (9: qué escribe tedious para una medianoche de Guatemala y qué mandan los modelos), `tests/db/localDates.dbtest.js` (4: lo mismo en SQL Server, más el orden de los grupos), y en el frontend `MilestoneDates` (5), `FlowDelete` (4), `GroupsViewActions` (7), `AccessibleControls` (4) y `utils/__tests__/dates` (3). Crecieron `GroupContext.test.jsx` (+3: el grupo guardado que ya no es tuyo), `Recordatorios.test.jsx` (+5: confirmaciones y Enter en «Add New List») y `test_orchestrator.py` (73 → 75: los roles del resumen del plan, sin nombres de íconos).

Al probar GitHub con `taskmate-fase4-demo` (7 dic) llegó `src/components/deploy/__tests__/DeploymentPanel.test.jsx` (6: vincular, vista del miembro, lista y fallo, recarga en vivo sin spinner, recarga al reconectar y desvincular). Crecieron `deployWebhookHandler.test.js` (+2), `github/repoPlan.test.js` (+4: hito existente, nada nuevo, hito sin tareas y fecha límite ≤ hito), `ProjectService.test.js` (+3: reutilizar hitos), `UserSession.test.js` (+3), `DeployPanel.test.jsx` (+1: el aviso se va con la versión en vivo), `RunControls.test.jsx` (+1: «Cancel» sobre una ejecución terminada), `RepoPlanCard.test.jsx` (+2), `test_repo_analysis.py` (+2: la fecha copiada en el nombre y la fecha límite ≤ hito) y `tests/db/project.dbtest.js` (+1: hitos reutilizados, también con dos guardados a la vez).

**Sin prueba propia** (según el código): las rutas `/api/deploy` y las 6 nuevas de `/api/github/tasks/:tid` por HTTP, el disparo de la revisión desde `webhookHandler`, los modelos de despliegues y `TaskFiles` contra BD, y `TaskFilesDialog` en el frontend (`DeploymentPanel` tiene prueba desde el 7 dic). Ver [limitaciones de pruebas](../01-proyecto/cierre-del-proyecto.md#pruebas).

## Reglas
- Cada cambio trae su prueba en la capa que toca.
- Las pruebas de BD solo contra un contenedor desechable. Nunca contra la BD de desarrollo.
- Ninguna prueba llama de verdad a GitHub, Groq, Ollama ni al servidor de IA local. La excepción son dos pruebas de Python que conectan a `127.0.0.1:9`, un puerto cerrado, para simular el servicio caído.
- `conftest.py` fija `LLM_PROVIDER=groq` (con una llave falsa), `AI_SERVER_URL` vacío y `LLM_STREAM_CHAT=1`, para que la `.env` local (la que escribe `local-up.sh`, con `LLM_PROVIDER=ollama`) no se meta en las pruebas. Las del modelo local usan su propio doble de Ollama.

## Dónde está en el código

| Archivo | Qué hace |
|---|---|
| `taskmate-api/jest.config.js` | Configuración de `npm test` (API) |
| `taskmate-api/jest.db.config.js` · `tests/db/setupEnv.js` · `tests/db/globalSetup.js` | Configuración de `npm run test:db`: copia `TEST_DB_*` sobre `DB_*` y aplica todas las migraciones pendientes (001–011) una vez por corrida |
| `taskmate-api/tests/github/helpers/fakeGitHub.js` | GitHub falso para las Fases 3 y 4 |
| `taskmate-api/mcp/pytest.ini` · `taskmate-api/mcp/tests/conftest.py` | Configuración de pytest y variables fijas de prueba |

## Para saber más
- Organización y detalle de las suites de la API: [taskmate-api/tests/README.md](../../taskmate-api/tests/README.md).
- Estado verificado: [al 26 nov 2026](../01-proyecto/cierre-del-proyecto.md#estado-verificado-al-26-nov-2026) y [al 3 nov 2026](../01-proyecto/cierre-del-proyecto.md#estado-verificado-al-3-nov-2026).
- Huecos de cobertura conocidos: [limitaciones de pruebas](../01-proyecto/cierre-del-proyecto.md#pruebas).
