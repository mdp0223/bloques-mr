# CLAUDE.md — Bloques MR (`bloques-mr`)

Juego de Realidad Mixta (Three.js + Webpack 5, basado en *WebXR First Steps*). Leé y respetá también `@AGENTS.md` para la estructura base del proyecto.

## Comandos principales
- `npm run dev`: inicia `webpack serve` en desarrollo (sirve `/shared/` desde `../shared` vía `webpack.config.cjs`).
- `npm run build`: **obligatorio** tras editar `src/`, porque el Hub local sirve `dist/` cuando existe.
- `npm run format`: formatea `./src/**/*` con Prettier.

## Contratos compartidos obligatorios (`/shared/`)
Importar dinámicamente en runtime (`import(/* webpackIgnore: true */ '/shared/...')`) dentro de `try/catch`:
- **`/shared/xr-kit.js` (`createSharedXRExperience`):** manos articuladas completas, Menú Universal, confort, audio 3D, oclusión/luz MR y guía FTUE (`onboardingSteps` en `src/index.js`).
- **`/shared/map-loader.js`:** soporte de mapas escaneados (`/shared/maps/manifest.json`), preservando el escenario MR por defecto si no hay mapa seleccionado.
- **`/shared/xr-permissions.js`:** botón/modal verificador de permisos previos a entrar en MR/VR.

## Nota importante sobre IWER (no duplicar)
- `bloques-mr` **ya integra `iwer` + `@iwer/devui` de forma nativa** en `src/init.js` (cuando no hay WebXR nativo). **No agregues** el script de `/shared/iwer-loader.js` ni `/shared/vendor/iwer-dev.js` en `src/index.html` porque causaría doble inicialización.

## Física, MR y presupuesto Meta Quest 3
- Preservar física rígida 3D, detección de manos/objetos, oclusión MR y analizador de luz.
- Mantener estilo ilustrado limpio («Dibujito Detallado»), `< 120` draw calls objetivo (tope `200`), máximo `1` `DirectionalLight` con sombra `1024×1024`, sin `EffectComposer` y `renderer.xr.setFoveation(1)`.

## Verificación y flujo Git
- Probá cambios en PC (IWER ya arranca solo en `src/init.js`) y verificá `npm run build` antes de hacer push.
- Usá el MCP `metavr` (`.mcp.json`) para consultar docs oficiales de Meta Quest / WebXR o debuggear en visor.
- Antes de editar: `git fetch origin && git pull --rebase`.
