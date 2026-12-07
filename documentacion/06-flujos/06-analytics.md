# Analytics: flujos

**En una frase:** el panel lee los números con un `GET` y pide recomendaciones por el WebSocket `/insights`; Node revisa que seas líder, arma los datos reales del equipo y el agente de Python los puntúa con ayuda del modelo (Gemma 4 local en Ollama; Groq solo si se usa el respaldo, según `LLM_PROVIDER`). Como el chat, Node guarda cada pedido y su respuesta por usuario y grupo: salir de la pestaña o recargar no pierde nada. Si la IA no responde, el panel lo dice y muestra una estimación con la carga actual.

## Pedir recomendaciones de asignación

```mermaid
sequenceDiagram
    autonumber
    actor L as Líder
    participant FE as Panel de analytics
    participant WS as WebSocket /insights
    participant DB as SQL Server
    participant PY as AnalyticsAgent en Python
    participant GQ as Modelo local: Gemma 4 en Ollama

    L->>FE: Escribe la tarea, elige la categoría y pulsa Get Recommendations
    FE->>WS: type analytics, action get_task_assignment_recommendations
    WS->>WS: Cuenta el pedido, máximo 10 por minuto
    WS->>DB: ¿Es líder del grupo?
    DB-->>WS: Sí
    WS->>DB: buildTeamContext, carga y experiencia de cada miembro en este grupo
    DB-->>WS: team_context
    WS->>WS: Guarda el pedido como pending en InsightsHistory, con un requestId propio
    WS-->>FE: analytics_history del grupo, a cada pestaña abierta del usuario
    FE-->>L: El pedido aparece como Analyzing... y la caja se vacía
    WS->>PY: Pedido con team_context, por el enlace con X-MCP-Secret
    PY->>PY: Puntaje fijo por persona, de 0 a 100
    PY->>GQ: generate_json de llm_service, prompt en modo JSON con los puntajes y la tarea
    alt El modelo responde un JSON válido
        GQ-->>PY: Puntajes ajustados, razones y plan
    else Falla, tarda más de 60 s o el JSON no sirve
        PY->>PY: Usa el puntaje fijo y razones simples
    end
    PY-->>WS: analytics_response con hasta 3 personas y el plan
    WS->>WS: Guarda la respuesta, aunque no haya ninguna pestaña abierta
    WS-->>FE: analytics_history con el pedido respondido
    FE-->>L: Recommended Assignees y AI Assignment Strategy
```

## Ciclo de vida de un registro de `TaskAnalytics`

```mermaid
stateDiagram-v2
    [*] --> pending: asignar a una persona, o siembra de demo
    [*] --> completed: siembra de demo de una tarea al 100 %
    pending --> completed: completar, editar a 100 % o PR fusionado
    pending --> failed: mandar a la papelera o borrar la lista
    pending --> reassigned: quitar a la persona
    completed --> [*]: borrar el grupo
    failed --> [*]: borrar el grupo
    reassigned --> [*]: borrar el grupo

    note right of pending: cuenta en Active Tasks
    note right of completed: guarda las horas desde la asignación
```

Quitar a una persona y volver a asignarla crea un registro `pending` nuevo. El viejo se queda como historial.

## Qué muestra el panel al pedir recomendaciones

```mermaid
flowchart TD
    A(["Pulsa Get Recommendations"]) --> B{"¿/insights conectado y enviado?"}
    B -->|"No"| N["Aviso «Not connected to the server.» y estimación con la carga; no se guarda"]
    B -->|"Sí"| C{"¿Node acepta el pedido?"}
    C -->|"No: límite, no es líder o dato inválido"| E["Aviso con el motivo y estimación con la carga; no se guarda y el texto queda en la caja"]
    C -->|"Sí"| P["Queda en «Your requests for this group» como Analyzing...; la caja se vacía"]
    P --> D{"¿Qué pasa en hasta 90 s?"}
    D -->|"analytics_response"| OK["Answered: tarjetas y plan del agente"]
    D -->|"Error de Python, enlace caído, success false o nada en 90 s"| F["No AI answer: el motivo y la estimación con la carga actual"]
    F -.->|"Si la respuesta llega tarde, la reemplaza"| OK
```

## Paso a paso

**Abrir el panel**
1. `/analytics` llama a `GET /api/analytics/dashboard/:groupId` con el JWT y el grupo activo (el del selector de la barra), y a la vez abre `/insights` con `?token=`. Al cambiar de grupo en el selector, el panel vuelve a pedir los números.
2. La API valida el `groupId` y revisa que seas líder del grupo (`isGroupLeader`).
3. Lee en paralelo el resumen, la carga y la experiencia; el panel arma tarjetas, barras y el mejor por categoría.

**Pedir recomendaciones** (primer diagrama)
1. El panel manda la descripción, la categoría y el grupo. También manda su tabla de carga, pero el agente no la usa.
2. Node cuenta el pedido, descarta cualquier `team_context` del navegador y exige ser líder.
3. Node arma el `team_context` con datos de este grupo solamente: asignaciones abiertas, capacidad y experiencia.
4. Python calcula un puntaje fijo con experiencia, tasa de éxito, carga y capacidad, y le pide al modelo que lo ajuste con `llm_service.generate_json`. El modelo es el que fija `LLM_PROVIDER` para todo el servicio Python: el local, Ollama (`gemma4:e2b-it-qat` con `format: json`; el que agrega `scripts/local-up.sh`), o Groq como respaldo en la nube (`openai/gpt-oss-20b`, en modo JSON; el valor por defecto si la variable falta).
5. Si el modelo falla, el agente responde igual con el puntaje fijo; el plan dice «Analytics-based assignment (LLM unavailable)…».
6. Node guarda el pedido y su respuesta en `InsightsHistory` y manda la lista del grupo (`analytics_history`) a cada pestaña abierta del usuario. Si no hay ninguna, la respuesta igual queda guardada.

**Volver a la pestaña o recargar**
1. Al conectar (y al cambiar de grupo) el panel manda `analytics_history` con el grupo activo.
2. Node revisa que siga siendo líder (`canViewTeamAnalytics`) y responde con los pedidos de ese grupo, el más nuevo primero; si ya no lo es, con una lista vacía.
3. Un pedido en curso sigue en «Analyzing...» y su respuesta llega en cuanto Python contesta.
4. Se guarda como el chat: en memoria de la API, por usuario y grupo, hasta 10 pedidos por grupo y 20 grupos. Se borra una hora después de cerrar la última pestaña de `/insights`, o al reiniciar la API.

**Registrar la actividad** (segundo diagrama)
- **Asignar** (`POST /api/usertask`): la API responde y después el hook crea el registro `pending`, con la categoría adivinada por palabras clave.
- **Completar, mandar a la papelera, borrar una lista o quitar a una persona:** el registro se cierra dentro de la misma transacción de la tarea.
- **Después de completar o mandar a la papelera:** el hook recalcula `UserExpertise` y `UserMetrics`, sin hacer esperar al usuario.
- **Job de métricas** (solo con `ANALYTICS_BATCH_ENABLED=true`): a la hora de `ANALYTICS_BATCH_SCHEDULE` (2:00 por defecto) recalcula `UserMetrics` y los puntajes de `UserExpertise`.

## Qué ve el usuario si algo falla

**Al abrir el panel.** Los textos rojos son el mensaje de la API, en inglés.

| Código (HTTP) | Cuándo | Qué ve el usuario |
|---|---|---|
| `NOT_GROUP_ADMIN` (403) | No es líder del grupo activo | «Team leaders only», y un 403 en la consola del navegador |
| `VALIDATION_ERROR` (400) | El `groupId` no es un UUID | «Could not load analytics data: groupId must be a valid UUID» y el panel en cero |
| `UNAUTHENTICATED` (401) | Sin token, o vencido | Se cierra la sesión y vuelve a «Sign In» |
| `RATE_LIMITED` (429) | Más de 300 peticiones a la API en un minuto | «Could not load analytics data: Too many requests. Wait a moment and try again.» |
| `INTERNAL_ERROR` (500) | Falla la base de datos | «Could not load analytics data: Failed to retrieve dashboard data» |
| `NETWORK_ERROR` | La API no está corriendo | «Could not load analytics data: Could not reach the server. Check your connection.» |

**Al pedir recomendaciones.** El panel dice el motivo y, si hay alguien con menos de 80 % de uso, muestra «Suggestion based on the current workload»: hasta 3 tarjetas armadas en el navegador con la tabla de carga. Si Node ya había guardado el pedido, el motivo queda en el historial como «No AI answer».

| Qué falla | Qué ve el usuario |
|---|---|
| `/insights` no conectó, o agotó sus 5 reintentos | «Not connected to the server.» y la estimación, sin guardar |
| Más de 10 pedidos por minuto (`RATE_LIMITED`; cuenta junto con los de analytics del chat) | «Too many requests: wait a minute and try again.» y la estimación, sin guardar; el texto sigue en la caja |
| El servicio Python está caído (`LLM_ERROR`) | Node espera hasta 5 s la conexión; el pedido queda «No AI answer»: «The AI service is unavailable.» |
| Falla el orquestador de Python, o se corta el enlace a mitad del pedido | «No AI answer»: «The AI service is unavailable.», al instante |
| Falla el cálculo dentro del agente (`success: false`) | «No AI answer»: «The analysis could not be completed.» |
| No llega nada en 90 s (el límite del chat) | «No AI answer»: «The AI took too long to answer.». Si la respuesta llega después, la reemplaza |
| El modelo (Ollama, o Groq si se usa el respaldo) falla, devuelve un JSON que no sirve o pasa su límite (`LLM_TIMEOUT_SEC`, 60 s por defecto) | Llegan tarjetas con el puntaje fijo, sin confianza |
| Con `LLM_PROVIDER=ollama`, Ollama está apagado o el modelo no está descargado | Lo mismo: tarjetas con el puntaje fijo. El detalle («is Ollama running?», «ollama pull …») solo queda en el log de Python |

- Los hooks nunca muestran errores: si fallan, lo anotan en el log de la API y la acción sobre la tarea sigue adelante.
- La estimación con la carga no se guarda: se arma con la tabla de carga del momento en que se mira.

## Para saber más

- La pantalla y sus textos: [05-interfaz/06-analytics.md](../05-interfaz/06-analytics.md)
- Quién puede hacer cada acción: [04-casos-de-uso/06-analytics.md](../04-casos-de-uso/06-analytics.md)
- Tablas y cómo se calculan los puntajes: [03-base-de-datos/06-analytics.md](../03-base-de-datos/06-analytics.md)
- Arquitectura del módulo: [02-arquitectura/06-analytics.md](../02-arquitectura/06-analytics.md)
- Limitaciones conocidas: [cierre de la línea de Pablo y estado](../01-proyecto/cierre-del-proyecto.md#analytics)
