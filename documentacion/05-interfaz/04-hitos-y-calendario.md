# Hitos y calendario: interfaz

**En una frase:** «Milestones» (`/block-diagram`) es un lienzo donde cada hito es una tarjeta y las flechas los conectan; «Calendar» (`/calendar`) muestra en un mes las fechas de los hitos y de las tareas del grupo activo.

## Pantallas

**Hitos: `/block-diagram`** (menú «Milestones» o tarjeta «Milestone Viewer» del inicio)

![Pantalla Milestone Planner del grupo Fitness App: barra para crear hitos, botón Import Task y siete hitos, cinco de ellos unidos por flechas](capturas/admin-hitos.jpg)

- Barra de arriba: nombre, descripción, fecha y el botón para crear. El botón dice qué falta: «Select a group first», «Name required» o «Date required»; con todo listo dice «Add Milestone».
- «Import Task»: lista las tareas del grupo que todavía no son hito.
- Un hito nuevo o importado aparece en el primer lugar libre de la parte visible del lienzo, sin tapar a otro.
- Lienzo: cada tarjeta muestra nombre, descripción, «Deadline», «Progress: N %» y el botón «Edit». Con 100 % se pone verde y dice «✓ Completed».
- Cada flecha lleva una etiqueta, «Prerequisite» o «Progressor». Un clic la cambia.
- Abajo a la izquierda: acercar, alejar, ajustar a la vista y bloquear el lienzo.
- En la captura (título «Milestone Planner», grupo «Fitness App») hay 7 hitos: cinco unidos por cuatro flechas (tres «Prerequisite» y una «Progressor») y dos sueltos, «Setup Done» y «Launch Ready»; «Design Complete» está al 100 %, en verde. El botón de crear dice «Name required» porque la barra está vacía.

**Calendario: `/calendar`** (menú «Calendar» o tarjeta «Calendar View» del inicio)

![Pantalla Your Calendar en enero de 2026: vista de mes con Today, Back y Next y las fechas de tareas e hitos de Fitness App](capturas/admin-calendario.jpg)

- Solo vista de mes, con «Today», «Back» y «Next».
- Cada evento es un hito o una tarea activa, con su nombre, en su fecha. Es de solo lectura.
- En la captura («Your Calendar», grupo «Fitness App») se ve enero de 2026 con tareas («Implement Core», «Test Core», «Test Advanced») e hitos («Core Features», «Advanced Features») en su fecha.

## Qué puedes hacer

| Rol | Hitos | Calendario |
|---|---|---|
| Miembro | Todo: crear, importar, editar, mover, fijar el %, completar, conectar, cambiar el tipo de flecha y borrar | Ver el mes |
| Líder o admin | Lo mismo que un miembro; no hay botones extra | Lo mismo |
| Sin grupo activo (al iniciar sesión queda activo tu primer grupo, si tienes alguno) | Ve «Select a group to view and create milestones.» y el botón «Select a group first» | Ve «Select a group to view the calendar.» |
| Sin sesión | Vuelve al login (`/`) | Vuelve al login |

Cómo se hace cada acción en el lienzo:
- **Conectar:** arrastrar desde uno de los 4 puntos del borde de una tarjeta y soltar sobre otra. La flecha apunta al hito donde se suelta.
- **Mover:** arrastrar la tarjeta. La posición se guarda al soltarla.
- **Fijar el %:** escribir un número de 0 a 100 en «Progress» y salir del campo. Otro valor vuelve al anterior. Si el hito es una tarea importada, la tarea toma el mismo %; y si se edita el % de la tarea en «Tasks», el hito lo sigue.
- **Editar:** botón «Edit» → ventana «Edit Milestone» con nombre, descripción y fecha → «Save».
- **Borrar:** clic en la tarjeta o en la flecha y tecla Backspace.

El grupo activo se elige con el selector junto al logo de la barra (`NavGroupSelector`) o con un clic en un grupo de «Groups». Al cambiarlo, el lienzo y el calendario cargan los datos del grupo nuevo. Las dos pantallas están por completo en inglés.

## Árbol de componentes

```mermaid
flowchart TD
    APP["App.js: rutas con sesión"] --> GC["GroupContext: grupo activo"]
    NGS["NavGroupSelector (navbar): cambia el grupo activo"] -.-> GC
    APP --> BD["BlockDiagram: /block-diagram"]
    APP --> CV["CalendarView: /calendar"]
    BD --> FL["Flow: barra, Import Task y lienzo"]
    BD --> POP["Ventana Edit Milestone"]
    BD --> SB1["Snackbar de error"]
    FL --> RF["ReactFlow de @xyflow/react"]
    FL --> SB2["Snackbar de error"]
    RF --> CN["CustomNode: tarjeta del hito"]
    RF --> FE["FloatingEdge: flecha y etiqueta"]
    RF --> CL["CustomConnectionLine: línea al arrastrar"]
    RF --> BGC["Background y Controls"]
    CV --> CARD["Card del design system"]
    CARD --> CAL["Calendar de react-big-calendar"]
    CARD --> AL["Alert de error"]
    GC -.->|"selectedGroupId"| FL
    GC -.->|"selectedGroupId"| CV
```

Snackbar: aviso rojo abajo al centro que se cierra solo a los 4 s.

## Dónde está en el código

| Archivo | Qué hace |
|---|---|
| `src/App.js` | Rutas `/block-diagram` y `/calendar`; sin sesión redirige a `/` |
| `src/components/BlockDiagram.jsx` | Página «Milestone Planner» y ventana «Edit Milestone» |
| `src/components/flow/Flow.jsx` | Carga hitos y flechas, barra de creación, «Import Task», guardar posición, conectar y borrar |
| `src/components/flow/CustomNode.jsx` | Tarjeta: campo «Progress», completar y botón «Edit» |
| `src/components/flow/FloatingEdge.jsx` | Flecha flotante con la etiqueta Prerequisite / Progressor |
| `src/components/flow/utils.js`, `flow/CustomConnectionLine.jsx` | Geometría de la flecha y línea mientras se arrastra |
| `src/components/CalendarView.jsx` | Calendario de mes con hitos y tareas |
| `src/components/GroupContext.jsx` | Grupo activo, guardado en `localStorage` (lo cambia `NavGroupSelector.jsx` desde la barra) |
| `src/constants/limits.js` | Largo máximo del nombre del hito (25) |
| `src/components/__tests__/FlowFitView.test.jsx` | Prueba el ajuste de la vista al cargar y al cambiar de grupo |

## Para saber más
- Mapa de todas las pantallas: [00-general.md](00-general.md)
- Paso a paso y mensajes de error: [06-flujos/04-hitos-y-calendario.md](../06-flujos/04-hitos-y-calendario.md)
- Permisos: [04-casos-de-uso/04-hitos-y-calendario.md](../04-casos-de-uso/04-hitos-y-calendario.md)
- Arquitectura del módulo: [02-arquitectura/04-hitos-y-calendario.md](../02-arquitectura/04-hitos-y-calendario.md)
- Limitaciones conocidas: [cierre de la línea de Pablo y estado](../01-proyecto/cierre-del-proyecto.md#limitaciones-conocidas)
