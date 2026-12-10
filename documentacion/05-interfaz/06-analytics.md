# Analytics: interfaz

**En una frase:** una sola pantalla, «Analytics» (`/analytics`), muestra al líder los números del grupo activo y le deja pedir a la IA quién debería hacer una tarea; un miembro solo ve el aviso «Team leaders only».

## Pantallas

**Panel del líder (`/analytics`).** El admin es líder de su grupo, aquí «Fitness App». Arriba, tres tarjetas: 1 miembro, 5 tareas activas y 0.0 % de avance. «Team Workload Distribution» tiene una barra, la del admin («No role», «0/5 (0%)»), y «Category Expertise» dice «No expertise data available». Abajo está el formulario «AI Task Assignment Recommendations».

![Panel de analytics del admin](capturas/admin-analytics.jpg)

**Vista de un miembro (`/analytics`).** La API responde 403 y la pantalla lo cambia por un aviso: «Team leaders only» y, debajo, «The analytics dashboard is only available to the group leader. Ask your leader to review the metrics, or switch to a group you manage.». El navegador igual registra el 403 en la consola. En la captura, `demo-miembro` con «Demo CI/CD».

![Aviso «Team leaders only» que ve demo-miembro en el grupo Demo CI/CD](capturas/miembro-analytics.jpg)

Partes del panel, de arriba abajo:
- **Encabezado:** «Team Analytics Dashboard», el filtro de rol («All Roles») y el botón «Refresh».
- **Tarjetas:**
  - «Team Members»: los miembros del grupo.
  - «Active Tasks»: los registros de analytics que siguen abiertos (`pending`).
  - «Project Completion»: completados ÷ (completados + abiertos).
- **«Team Workload Distribution»:** una barra por cada miembro del grupo, con su carga sobre su capacidad y el porcentaje de uso, por ejemplo «3/5 (60%)».
  - Bajo el nombre van todos sus roles en este grupo, separados por coma; quien no tiene ninguno muestra «No role».
  - Verde hasta 60 %, ámbar sobre 60 % y rojo sobre 80 %.
  - La capacidad es lo máximo que la persona tuvo abierto a la vez en este grupo, o 3 si aquí no tiene historial.
- **«Category Expertise»:** por cada categoría, el nombre del mejor y su puntaje sobre 100, calculado solo con las tareas cerradas de este grupo.
- **«AI Task Assignment Recommendations»:** «Task Description», «Category» y «Get Recommendations».

Todo el panel cuenta solo este grupo: las tarjetas, las barras (tareas y capacidad), la experiencia y los datos que recibe la IA. Lo que la persona hace en otros grupos no cambia nada aquí.

## Qué puedes hacer

**Líder** (el admin del grupo, o un miembro con un rol cuyo nombre contiene «leader»):
- **Ver el panel** del grupo activo, que se elige con el selector junto al logo de la barra (`NavGroupSelector`) o con un clic en un grupo de «Groups». Al cambiar de grupo, se recarga solo.
- **«Refresh»:** vuelve a pedir los números a la API. Mientras tanto dice «Refreshing...» y el panel sigue en pantalla, con lo escrito en la caja de la IA.
- **Filtro de rol:** «All Roles», los roles que tienen de verdad los miembros del panel (en orden alfabético) y «No role» si alguien no tiene ninguno.
  - Filtra en el navegador: un miembro aparece si cualquiera de sus roles es el elegido; «No role» deja solo a los que no tienen rol.
  - Vuelve a «All Roles» al cambiar de grupo, o si tras un «Refresh» ya nadie tiene el rol elegido.
  - Si nadie tiene ese rol: «No team members found for role: …». Si la tabla está vacía con «All Roles»: «No workload data available».
- **Pedir recomendaciones:**
  - Escribe la tarea, elige la categoría (Frontend, Backend, Database, Testing o General) y pulsa «Get Recommendations».
  - El botón está apagado mientras la descripción esté vacía o haya un pedido en curso, y entonces dice «Analyzing...».
  - El pedido aparece en «Your requests for this group» y la caja se vacía. Cada pedido muestra la tarea, la categoría, la fecha y su estado: «Analyzing...», «Answered» o «No AI answer». El más nuevo va arriba y abierto; los anteriores, cerrados (un clic los abre).
  - **Como en el AI Bot, no se pierde:** se puede salir de la pestaña, recargar o abrir otra pestaña; al volver están los pedidos del grupo, y una respuesta que llegó mientras tanto ya está ahí. Se guardan en la API (hasta 10 por grupo) y se borran una hora después de cerrar la última pestaña, o al reiniciar la API.
  - Cada respuesta trae hasta 3 tarjetas en «Recommended Assignees:», con puesto, nombre, puntaje sobre 100 y razón; si la IA los dio, también la confianza y «Growth Opportunity». La IA es el modelo local (Gemma 4 en Ollama) o, si el servidor usa el respaldo (`LLM_PROVIDER=groq`), Groq; la pantalla no dice cuál fue. Si la IA no encontró a nadie: «The AI found no one to recommend for this task.».
  - Debajo, «AI Assignment Strategy:» trae el tipo de plan, la persona principal («Primary») y su razón; a veces también un enfoque alternativo y el valor estratégico.
  - Cada grupo tiene sus pedidos: al cambiar de grupo se ven los del nuevo, y una respuesta tardía del anterior no aparece aquí.
  - Las recomendaciones no asignan nada: para asignar se usa [Tareas](03-tareas.md).

**Miembro sin liderazgo:** solo ve «Team leaders only». Para ver el panel tiene que cambiar, desde el selector de la barra, a un grupo que lidere.

**Sin grupo activo:** «Select a group to view analytics.» (el selector de la barra dice «Select a group»).

Al abrir el panel o cambiar de grupo aparece «Loading analytics data...». Si la API falla, sale un aviso rojo «Could not load analytics data: …» y el panel queda en cero.

**Cuando la IA no responde.** El panel dice por qué y muestra una estimación armada en el navegador con la tabla de carga, rotulada «Suggestion based on the current workload».
- **Sin guardar** (recuadro rojo bajo el formulario, con «(not saved)»): sin conexión con `/insights` («Not connected to the server.») o pedido rechazado, por ejemplo «Too many requests: wait a minute and try again.». La descripción queda en la caja.
- **En el historial** («No AI answer»): «The AI service is unavailable.», «The analysis could not be completed.» o, a los 90 s sin respuesta, «The AI took too long to answer.». Si la respuesta llega tarde, reemplaza al aviso.
- Toma hasta 3 personas con menos de 80 % de uso, de la más libre a la menos libre, con textos fijos en inglés como «estimated 1-2 weeks». A quien tiene rol le agrega «Their … expertise aligns well…» y la línea «Expertise: …»; a quien no tiene rol, ninguna de las dos.
- Se calcula con la carga del momento en que se mira. Si la tabla de carga está vacía, solo aparece el motivo.

## Árbol de componentes

```mermaid
flowchart TD
    NAV["Navbar<br/>entrada «Analytics»"] --> APP["App (src/App.js)<br/>ruta /analytics, solo con sesión, carga diferida"]
    NAV --> NGS["NavGroupSelector<br/>selector de grupo junto al logo"]
    NGS -.->|"cambia el grupo activo"| GC
    APP --> AD["AnalyticsDashboard<br/>carga los datos y decide qué vista mostrar"]
    GC["GroupContext<br/>grupo activo"] -.->|"selectedGroupId"| AD
    AD --> API["api.get de src/api/client.js<br/>GET /api/analytics/dashboard/:groupId"]
    AD --> AR["useAiRecommendations<br/>pedidos guardados del grupo, caja y envío"]
    AR --> WS["useWebSocket<br/>conexión a /insights con ?token="]
    AD --> MC["MetricCard x3<br/>miembros, tareas activas y avance"]
    AD --> WC["WorkloadChart<br/>barras de carga y filtro de rol"]
    AD --> EL["ExpertiseList<br/>mejor por categoría"]
    AD --> FB["buildFallback<br/>estimación con la carga"]
    AD --> TR["TaskRecommendations<br/>formulario y «Your requests for this group»"]
    TR --> HE["HistoryEntry<br/>un pedido: estado, tarjetas y plan"]
    TR -.-> AR
    HE -.-> FB

    classDef local fill:#f3f4f6,stroke:#6b7280,color:#111827
    class FB local
```

En gris, la estimación con la carga que se arma en el navegador cuando la IA no responde. Las líneas punteadas son datos o funciones que llegan por props o por contexto.

## Dónde está en el código

| Archivo | Qué hace |
|---|---|
| `src/components/AnalyticsDashboard.jsx` | La pantalla completa: carga, aviso «Team leaders only», tarjetas, barras, experiencia, los pedidos guardados a la IA (`useAiRecommendations`) y la estimación con la carga (`buildFallback`) |
| `src/components/AnalyticsDashboard.css` | Estilos del panel |
| `src/hooks/useWebSocket.js` | Abre `/insights`, envía `ping` cada 30 s y reconecta hasta 5 veces |
| `src/api/client.js` | Llama a la API con el JWT y pasa el código de error (`NOT_GROUP_ADMIN`) a la pantalla |
| `src/config.js` | `WS_BASE`: la dirección de los WebSockets (`REACT_APP_WS_URL`; por defecto `ws://<host de la página>:9000`) |
| `src/App.js`, `src/components/Navbar.jsx` | La ruta `/analytics` y su entrada en el menú |
| `src/components/NavGroupSelector.jsx`, `src/components/GroupContext.jsx` | El selector de grupo de la barra y el grupo activo, guardado en `localStorage` |
| `src/components/__tests__/AnalyticsDashboard.test.jsx` | 10 pruebas: el aviso para quien no es líder, otros errores, el filtro de rol (opciones, «No role», varios roles, reinicio) y la estimación con un miembro sin rol |
| `src/components/__tests__/AnalyticsRecommendationsHistory.test.jsx` | 9 pruebas de los pedidos a la IA: se recuperan al volver, el envío, el cambio de grupo, «Refresh» sin borrar la caja y los avisos cuando la IA no responde |

## Para saber más

- Quién puede hacer qué: [04-casos-de-uso/06-analytics.md](../04-casos-de-uso/06-analytics.md)
- Qué pasa al pedir recomendaciones y si algo falla: [06-flujos/06-analytics.md](../06-flujos/06-analytics.md)
- De dónde salen los números: [03-base-de-datos/06-analytics.md](../03-base-de-datos/06-analytics.md)
- Todas las pantallas y la navegación: [00-general.md](00-general.md)
- Limitaciones conocidas: [cierre de la línea de Pablo y estado](../01-proyecto/cierre-del-proyecto.md#analytics)
