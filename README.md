# PIXKEY3D Catalog Generator

Un sistema completo para generar y administrar un catálogo de productos de impresión 3D, incluyendo configuración de precios por volumen y generación amigable para impresión/PDF.

## Requisitos

- [Bun](https://bun.sh) (v1.0+)

## Instalación y Ejecución Local

1. Instalar dependencias:
   ```bash
   bun install
   ```

2. Iniciar el servidor:
   ```bash
   bun run index.ts
   ```

El servidor iniciará en `http://localhost:3000`.

La base de datos SQLite y las imágenes subidas se guardarán automáticamente en la carpeta `data/` que se crea al iniciar.

## Administración

- **URL:** `http://localhost:3000/admin`
- **Usuario por defecto:** `Frxn5J`

La contraseña se configura con la variable de entorno `ADMIN_PASSWORD`. Por seguridad no se versiona una contraseña real en GitHub.

Para local, copia `.env.example` a `.env` y define tus valores:

```bash
ADMIN_USERNAME=Frxn5J
ADMIN_PASSWORD=tu_contraseña
SESSION_SECRET=un_string_largo_y_aleatorio
LLM_BASE_URL=https://api.openai.com/v1
LLM_API_KEY=tu_api_key
LLM_MODEL=gpt-4o-mini
LLM_TEMPERATURE=0.7
LLM_DESCRIPTION_MAX_WORDS=45
QWEN_IMAGE_ENDPOINT=https://tu-endpoint-imagen.example.com/generate
QWEN_IMAGE_BASE_URL=https://aiapibun.duckdns.org
QWEN_IMAGE_ROUTE=/v1/images/edits
QWEN_IMAGE_API_KEY=opcional_si_tu_endpoint_lo_requiere
QWEN_IMAGE_MODEL=qwen-image-edit
QWEN_IMAGE_TIMEOUT_MS=120000
```

## IA para Descripciones de Catálogo

En los formularios de producto y en el importador de MakerWorld hay un botón **Adaptar a catálogo con IA**. Este toma la descripción actual y la transforma en un texto comercial en español, más descriptivo y orientado a venta, antes de guardar el producto.

La integración usa una API compatible con OpenAI Chat Completions y se configura por entorno:

- `LLM_BASE_URL`: URL base compatible con OpenAI, por defecto `https://api.openai.com/v1`.
- `LLM_API_KEY`: API key del proveedor.
- `LLM_MODEL`: modelo a usar, por defecto `gpt-4o-mini`.
- `LLM_TEMPERATURE`: creatividad del texto, por defecto `0.7`.
- `LLM_DESCRIPTION_MAX_WORDS`: límite máximo de palabras para que la descripción quepa en la tarjeta de producto, por defecto `45`.

## IA para Imágenes de Catálogo

En el importador de MakerWorld hay un botón **Mejorar imagen** debajo de la sección de imágenes. Toma la imagen seleccionada, pegada o subida y la manda al endpoint configurado para generar una foto de catálogo con fondo blanco.

La petición se envía como JSON al endpoint resuelto con `prompt`, `image`, `imageUrl`, `image_url`, `response_format`, `source`, `intent` y `options`. Si `QWEN_IMAGE_API_KEY` existe, se manda como `Authorization: Bearer ...`.

Si tu servicio usa una base compatible con OpenAI, usa:

```env
QWEN_IMAGE_BASE_URL=https://aiapibun.duckdns.org
QWEN_IMAGE_ROUTE=/v1/images/edits
QWEN_IMAGE_MODEL=qwen-image-edit
```

También puedes usar `QWEN_IMAGE_ENDPOINT` como endpoint final completo. Si termina en `/v1`, el sistema lo resuelve automáticamente a `/v1/images/edits`.

Variables disponibles:

- `QWEN_IMAGE_BASE_URL`: base URL del gateway, por ejemplo `https://aiapibun.duckdns.org`.
- `QWEN_IMAGE_ROUTE`: ruta de edición/generación de imagen, por defecto `/v1/images/edits`.
- `QWEN_IMAGE_ENDPOINT`: endpoint final completo. Si se usa base URL, no es necesario.
- `QWEN_IMAGE_API_KEY`: opcional, token bearer para tu endpoint.
- `QWEN_IMAGE_MODEL`: modelo de imagen que debe recibir tu endpoint. Si se deja vacío, no se manda y el endpoint usa su default.
- `QWEN_IMAGE_PROMPT`: opcional. Si no se define, usa un prompt optimizado para producto centrado, fondo blanco, estilo estudio, sin texto ni marcas de agua.
- `QWEN_IMAGE_TIMEOUT_MS`: timeout de la petición, por defecto `120000`.

El sistema intenta guardar localmente la imagen generada en `data/uploads/products` si el endpoint responde con una imagen binaria, data URL, base64 o URL descargable. Si solo devuelve una URL remota no descargable, se usa esa URL en el producto.

## Personalización Visual

Desde `Admin > Configuración` puedes modificar la identidad visual del catálogo sin tocar código:

- Nombre, logo, subtítulo de portada y título de productos.
- WhatsApp de cotizaciones para el carrito público.
- Paquetería, costo de envío estimado y mínimo de piezas para envío gratis.
- Texto de bienvenida y texto de contacto con soporte para HTML administrado.
- Colores de marca: primario, secundario y acento.
- Fondos y colores por sección: portada, bienvenida, productos, contacto, tarjetas y tablas.
- Tipografías para textos y encabezados.
- Carga de archivos de fuente para textos y encabezados (`.woff`, `.woff2`, `.ttf`, `.otf`).
- Redondeos, sombras, estilo de tarjetas, densidad del layout y ajuste de imágenes.
- Formas decorativas: activar/desactivar, tipo, color, opacidad y blur.
- Vista previa del documento dentro del admin, con modo desktop/móvil.
- CSS personalizado avanzado junto a la vista previa, aplicado en vivo antes de guardar.

Todas estas opciones se guardan en SQLite dentro de la tabla `config`.

## Despliegue con Docker / Coolify

El proyecto incluye un `Dockerfile` y un `docker-compose.yml` listos para usar, ideales para plataformas como Coolify.

**Variables de entorno recomendadas para producción:**
- `NODE_ENV=production`
- `ADMIN_USERNAME=tu_usuario`
- `ADMIN_PASSWORD=tu_contraseña_segura` *(obligatoria)*
- `SESSION_SECRET=un_string_largo_y_aleatorio`
- `QWEN_IMAGE_ENDPOINT=tu_endpoint_de_mejora_de_imagen`

**Persistencia de datos:**
El contenedor utiliza un volumen montado en `/app/data`. Asegúrate de que tu plataforma de despliegue (Coolify) mantenga este volumen para no perder los datos de SQLite (`catalog.sqlite`) ni las imágenes subidas (`/app/data/uploads`).

## Funciones de PDF
La ruta `/imprimir` cuenta con un botón en la esquina superior derecha que permite imprimir el catálogo. El sistema utiliza reglas CSS (`@media print`) para optimizar la vista de impresión, forzando saltos de página y ocultando elementos de interfaz innecesarios. Desde el diálogo de impresión de cualquier navegador moderno, puedes elegir "Guardar como PDF".

## Catálogo con Cotización

La ruta `/catalogo` muestra el catálogo sin botones de admin ni impresión. Cada producto permite agregar cantidades a un carrito. El total se calcula según el volumen total de piezas y las tablas de precios configuradas.

El carrito incluye envío estimado configurable desde admin. Por defecto usa `Estafeta`, `$150 MXN` y envío gratis desde `501` piezas. Al presionar **Cotizar por WhatsApp**, el sistema exige nombre y código postal, guarda la cotización en SQLite y luego abre WhatsApp con el detalle del pedido y folio interno.

Las cotizaciones guardadas se consultan en `Admin > Cotizaciones` (`/admin/quotes`). Incluyen cliente, código postal, piezas, productos, subtotal, envío, total y mensaje enviado a WhatsApp.

## Planificador de producción

`Admin > Producción` abre el cronograma. Los pedidos con anticipo pagado aparecen en "Pedidos pagados por planear":

1. **Planear**: eliges las impresoras que participan y, **por cada pieza del pedido** (cada producto tiene su propia placa y su propio tiempo), indicas cuántas piezas caben por placa en cada impresora; los minutos por placa se sugieren con los minutos por pieza del producto. Las **piezas de cada impresora las calcula el sistema**: va placa por placa y manda cada una a la impresora que la termine primero, contando lo que ya tiene pendiente. También eliges el filamento y los gramos, que se descuentan del inventario.
2. **Cronograma por horas**: el sistema genera las tandas (una placa = una tanda) y calcula inicio y fin de cada una, por impresora, en orden de prioridad del pedido. Las tandas solo arrancan en el **horario de trabajo** (`Producción > Horario de trabajo`: por día, impresión nocturna sí/no y zona horaria).
3. **Te pregunta, no adivina**: si una tanda debía empezar y la impresora no tiene nada en curso, pregunta si ya empezó (o pospone). Si una tanda pasó de su hora estimada, pregunta si ya terminó, cuántas piezas buenas salieron, si sigue imprimiendo o si falló.
4. **Merma**: lo que no salió bien se reprograma solo (completa placas a medias, agrega tandas a la impresora con menos carga) y el filamento perdido se descuenta del inventario. Si salen piezas de más, se recortan tandas pendientes.

5. **Cambios sobre la marcha**: aunque el pedido ya esté en curso puedes ocupar una impresora por ratos con otra cosa ("Ocupar impresora un rato": el cronograma rodea ese hueco y se libera con "Ya la desocupé") y editar cada tanda desde "Ver y editar tandas": piezas, minutos e impresora (las pendientes), piezas y minutos (la que ya imprime), devolver a pendiente una tanda marcada como iniciada por error, o quitar una pendiente. Las piezas que sobren o falten se reacomodan en las demás tandas del pedido.

El cronograma guarda solo hechos (qué empezó, qué terminó, piezas buenas); las horas planeadas se recalculan en cada cambio con `src/lib/production-schedule.ts`. Los datos viven en `production_jobs`, `production_lines` (una por pieza del pedido), `production_assignments`, `production_batches` y `production_blocks` (ratos ocupados).

## Métricas del sitio

Panel en **Herramientas → Métricas del sitio** (`/admin/metricas`, solo superusuario y admin). Mide el sitio público sin cookies ni servicios externos:

- **Visitas** a `/`, `/catalogo`, `/aviso-privacidad`, `/terminos` y `/imprimir` se cuentan en el servidor (`src/routes/analytics.ts`, middleware en `publicRoutes`).
- **Eventos del navegador** llegan por `POST /api/e` (`wa_click`, `wa_open`, `add_to_cart`, `quote_modal`, `search`, `filter`, `feat_click`, `engage`). Cualquier otro nombre se descarta. El script está en `TRACKING_SCRIPT` y se inserta en inicio, catálogo y páginas legales.
- **Cotización guardada** (`quote_saved`) se registra en el servidor dentro de `POST /api/quotes`.
- Los botones de WhatsApp llevan `data-wa="ubicación"` (nav, hero, precios, proceso, ubicación, banner, pie); cualquier otro enlace a `wa.me` cuenta como `enlace`.

Qué muestra: personas que abrieron WhatsApp, embudo (sitio → catálogo → carrito → datos → cotización guardada → WhatsApp), visitantes y contactos por día, origen (Google, Facebook, directo…) y UTM, botón de WhatsApp que más funciona, páginas con tiempo y scroll, productos agregados, búsquedas y filtros, dispositivos, horas pico, últimos contactos y comparación con el periodo anterior.

Privacidad: no se guarda la IP. El visitante es `sha256(sal + día + IP + navegador)` recortado, así que cambia cada día (los visitantes se cuentan por día). Se ignoran robots, vistas previas de enlaces, sesiones de administrador y navegadores con «No rastrear» / GPC. Los datos se borran solos a los 400 días. Se puede pausar o borrar todo desde el mismo panel (`analytics_enabled` en `config`). El aviso de privacidad incluye una nota sobre estas estadísticas.

Tabla: `analytics_events`. Para que una campaña aparezca, agrega `?utm_source=facebook&utm_campaign=nombre` al enlace.

## Mis pedidos (cuenta del cliente)

Cada cliente tiene su cuenta en `/mis-pedidos`. El acceso está en el menú de la portada, bajo los botones de la portada («Sigue su avance») y en el pie de página.

- **Alta del cliente (admin):** en **Cotizaciones → Clientes** se crea el cliente (nombre, WhatsApp, código postal). También se puede crear desde una cotización con «Crear cliente con los datos de esta cotización», o asignarla a un cliente existente; la cotización manual trae un selector de cliente. Una cotización hecha desde el catálogo por un cliente con sesión iniciada queda en su cuenta sola.
- **Enlace único de registro:** en la ficha del cliente, «Generar enlace de registro» da una dirección `/registro/<token>` que se muestra una sola vez, con botón de copiar y de enviar por WhatsApp. Sirve una vez, vale 14 días y se guarda solo cifrado (SHA-256). Con él, el cliente pone su correo y una contraseña (8 caracteres o más, guardada con `Bun.password`). Si olvida la contraseña, se genera otro enlace y con él crea una nueva; eso cierra sus sesiones abiertas.
- **Sesión:** cookie firmada `pk_cliente` (30 días, HttpOnly, SameSite Lax) con el id del cliente y su versión de sesión. Cambiar la contraseña, usar un enlace nuevo o «Cerrar sus sesiones» en el admin invalida las cookies anteriores. Entrar tiene un tope de 10 intentos cada 15 minutos por IP y por correo, y el error no dice cuál dato falló.
- **Qué ve el cliente:** *En curso* (pedidos en producción y los enviados hasta 7 días tras entregarse, con avance, recorrido, rastreo, historial, productos e importes; el pagado y el saldo salen solo si hay pagos registrados), *Cotizaciones* (en revisión o pendientes de pago), *Historial* (pedidos finalizados) y *Mi cuenta* (datos y cambio de contraseña). Solo ve lo asignado a su cuenta. Las páginas llevan `noindex` y `Cache-Control: private, no-store`.
- **Avance real:** sale del planificador (`src/lib/order-progress.ts`). Pedido tomado vale 5 %, programado 10 a 15 % según se acerque la hora de inicio, fabricación 15 a 90 % según las piezas buenas, listo para enviar 92 % y enviado 100 %. El panel se refresca solo cada 30 segundos (`/mis-pedidos/panel`).
- **Envío:** en el admin, dentro del pedido del cronograma (o en Finalizadas), se escribe la guía de Estafeta generada con Envíos Perros. Eso marca el pedido como enviado y el cliente ve la barra de rastreo de 5 puntos: guía generada, recolectado, en tránsito, en reparto y entregado.
- **Rastreo (`src/lib/tracking.ts`):** el servidor consulta la herramienta pública de Estafeta (`cs.estafeta.com`) cada 15 minutos, como mucho una vez cada 10 minutos por guía, y deja de hacerlo 45 días después del envío o al entregarse. No es una API oficial: si Estafeta cambia su página, el panel avisa «No pudimos consultar Estafeta ahora» y muestra el último dato. El admin puede fijar el punto del trayecto a mano y ver qué respondió Estafeta (`shipments.last_raw`).
- **Tablas:** `customers`, `quotes.customer_id`, `shipments` y `shipment_events`.

## Servidor MCP (automatizar cotizaciones y cronogramas con Claude)

`src/mcp/` es un servidor [MCP](https://modelcontextprotocol.io) por stdio con 44 herramientas. Un cliente (Claude Code, Claude Desktop…) puede cotizar, planear las impresoras y llevar el taller hablando en lenguaje natural. El archivo `.mcp.json` ya lo registra para Claude Code como `pixkey3d`; también se puede lanzar a mano con `bun run mcp`.

**Importante:** trabaja directamente sobre la base SQLite (`data/catalog.sqlite`, o la que indique `CATALOG_DB_PATH`), sin pasar por el login del admin, y reutiliza la misma lógica que el panel (precios por volumen, envío, IVA y el motor del cronograma). Solo debe correr donde esté la base de datos real. En producción lo hace el propio contenedor por HTTP (ver *Despliegue en producción con Coolify*); en local, por stdio con `.mcp.json`.

| Área | Herramientas |
| --- | --- |
| Cotizaciones | `list_products`, `get_shipping_and_tax_rules`, `create_quote` (con `dry_run`), `list_quotes`, `get_quote`, `set_quote_status`, `set_quote_invoice`, `set_item_print_values` |
| Cronograma | `get_production_board`, `get_printer_schedule`, `plan_order`, `get_order_plan`, `move_order_priority`, `remove_order_plan`, `replan_production`, `set_work_hours` |
| Taller | `start_batch`, `finish_batch`, `postpone_batch`, `extend_batch`, `update_batch`, `delete_batch`, `unstart_batch`, `block_printer`, `unblock_printer` |
| Inventario | `list_printers`, `list_filaments`, `create_printer`, `create_filament` |
| Clientes y dinero | `list_customers`, `create_customer`, `assign_quote_to_customer`, `register_payment`, `list_payments`, `get_financial_summary` |
| Envíos | `get_shipment`, `save_shipment`, `set_shipment_stage` |
| Catálogo y MakerWorld | `search_makerworld`, `search_and_import_makerworld`, `import_makerworld_product`, `import_makerworld_collection`, `list_categories`, `update_product` |

Flujo típico: `create_quote` → `register_payment` con `set_status=produccion` al llegar el anticipo → `plan_order` (impresoras y piezas por placa) → `start_batch` / `finish_batch` conforme se imprime. Las horas se escriben como `2026-12-23 09:00` (hora del taller), ISO con zona o `now`. Pruebas: `tests/mcp.test.ts`, `tests/mcp-makerworld.test.ts`.

**MakerWorld:** `search_and_import_makerworld` busca por palabra clave y agrega al catálogo los primeros N modelos que aún no estén (nombre, imagen, gramos y minutos del perfil de impresión, descripción reescrita por la IA si hay `LLM_API_KEY`, y categoría sugerida). Usa el mismo scraper del admin, así que necesita FlareSolverr (`FLARESOLVERR_URL`): sin él Cloudflare bloquea la descarga. Los productos nuevos quedan con la tabla de precios general.

## Despliegue en producción con Coolify

La imagen (`Dockerfile`) y el `docker-compose.yml` ya están listos para Coolify. El compose levanta dos servicios: la app (`catalog`) y FlareSolverr (lo necesita el scraper de MakerWorld para pasar Cloudflare).

1. **Sube el código a Git.** Coolify construye desde el repositorio: lo que no esté commiteado y empujado no se despliega.
2. En Coolify: *New Resource → Docker Compose* (o *Application* con tu repo y build pack **Docker Compose**), rama a desplegar y archivo `docker-compose.yml`.
3. **Dominio:** en el servicio `catalog` escribe `https://tu-dominio.com:3000` (el `:3000` es el puerto interno al que debe enrutar el proxy). Es importante usar HTTPS: la cookie de sesión del admin exige HTTPS y por IP/HTTP no podrás iniciar sesión.
4. **Variables de entorno** (pestaña *Environment Variables*; la lista completa está en `.env.example`):
   - Obligatoria: `ADMIN_PASSWORD`. Sin ella el compose no arranca.
   - Opcionales: `ADMIN_USERNAME`, `LLM_*`, `QWEN_IMAGE_*`, `CLOUDINARY_URL`, `VAPID_*`, `SESSION_SECRET`. Las que dejes vacías se ignoran; `SESSION_SECRET` y las claves VAPID se generan solas y se guardan en el volumen.
   - `FLARESOLVERR_URL` ya apunta al servicio interno; no hace falta tocarla.
5. **Volumen persistente:** `catalog_data` → `/app/data` guarda la base SQLite, las imágenes subidas y la caché. Si lo pierdes pierdes todo; actívale respaldos en Coolify y/o descarga copias desde el admin.
6. **Health check:** la imagen incluye uno (`/healthz`, comprueba que la base responde). Coolify lo usa para saber cuándo el contenedor está listo.
7. **Una sola réplica:** SQLite no admite varias instancias escribiendo a la vez; no escales `catalog`.

**Migrar datos de un servidor existente:** detén la app vieja (para que la base quede consistente, con el WAL integrado), copia el contenido de su carpeta `data/` y colócalo en el volumen `catalog_data` del nuevo despliegue antes de iniciar la app. La imagen corrige los permisos al arrancar.

**Servidor MCP en producción (arranca con el contenedor):** la propia app atiende el MCP por HTTP en `POST /mcp`, así que no hay nada más que iniciar. Está **apagado** hasta que definas `MCP_TOKEN` en Coolify (mínimo 24 caracteres; genera uno con `openssl rand -hex 32`). Ese token da acceso de escritura a cotizaciones, pagos, producción y catálogo, así que trátalo como una contraseña: se exige en cada petición (`Authorization: Bearer …`), se compara en tiempo constante, bloquea la IP tras 10 intentos fallidos y rechaza peticiones con cabecera `Origin` (navegadores). Para conectar Claude Code desde tu computadora:

```bash
claude mcp add --transport http pixkey3d https://tu-dominio.com/mcp --header "Authorization: Bearer TU_TOKEN"
```

Como corre dentro del contenedor, usa directamente la base del volumen y alcanza a FlareSolverr, así que la búsqueda en MakerWorld funciona. Los conectores personalizados de claude.ai piden OAuth, que este endpoint no implementa: úsalo con Claude Code u otro cliente MCP que acepte cabeceras. Si prefieres no exponerlo, la alternativa es `docker exec -i -u bun <contenedor> bun run mcp` (con `-u bun` para no crear archivos de la base propiedad de root).

**Probar la imagen en local:** `docker compose up --build` y abre `http://localhost:3000` solo si añades temporalmente `ports: ["3000:3000"]` al servicio `catalog` (el compose no publica puertos para no chocar con el proxy de Coolify).
