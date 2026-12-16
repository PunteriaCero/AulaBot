# Planificación docente de robótica en AulaBot

Este contexto organiza propuestas docentes para enseñar robótica con AulaBot, articuladas con los marcos curriculares y las necesidades de cada institución.

## Planificación y currículo

**Planificación didáctica anual**:
Documento de trabajo docente que organiza los propósitos, aprendizajes, contenidos, secuencias, actividades y evaluación de un curso durante el año, en relación con el diseño curricular aplicable.
_Avoid_: Plan de estudios, cuando se refiere a la planificación del docente.

**Plan de estudios**:
Estructura curricular oficial que establece la autoridad educativa competente; no es la planificación anual que elabora cada docente.
_Avoid_: Planificación anual, cuando se refiere al currículo oficial.

**Núcleos de Aprendizajes Prioritarios (NAP)**:
Aprendizajes acordados federalmente que sirven de base común y se incorporan a los documentos curriculares jurisdiccionales. Los NAP de Educación Digital, Programación y Robótica se organizan por ciclos, no como una secuencia nacional fija para cada año.

## Informes y soporte

**Informe de diagnóstico**: Archivo con información técnica registrada por AulaBot para ayudar a identificar un error; la persona usuaria puede revisarlo antes de compartirlo.

**Issue de GitHub**: Reporte de error o solicitud publicada en el seguimiento del proyecto; se distingue del informe de diagnóstico que puede adjuntarse como evidencia.

## Hardware y circuitos

**Familia de chip**:
Variante de SoC ESP32, como ESP32, ESP32-S2, ESP32-S3, ESP32-C3 o ESP32-C6. La familia identifica el chip, no la distribución física de una placa de desarrollo.

**Perfil de placa**:
Modelo y revisión concretos de una placa de desarrollo ESP32. Define el orden físico de sus conectores y qué GPIO están expuestos o disponibles.

**Perfil activo del dispositivo**:
Perfil de placa que identifica el modelo físico de un ESP32 en uso. Puede diferir del perfil objetivo de un proyecto y se compara antes de sincronizarlo.

**Firmware desactualizado**:
Firmware que no cumple las versiones de firmware o esquema requeridas por la PWA. La incompatibilidad del perfil de placa es un problema distinto y no indica por sí sola que el firmware esté desactualizado.

**Actualización del frontend**:
Nueva versión de la interfaz web de AulaBot publicada para la PWA. Es independiente del firmware de la placa y se aplica al actualizar la página.

**Consentimiento de analítica**:
Autorización explícita de una persona adulta responsable para permitir que la aplicación comparta datos de interacción con un servicio de analítica. Puede retirarse posteriormente.

**Conexión serie**:
Enlace entre la PWA y la placa ESP32 para enviar comandos y recibir respuestas.

**Conexión Wi-Fi**:
Enlace inalámbrico que establece el ESP32 con una red local mediante un punto de acceso.

**Red disponible Wi-Fi**:
Red inalámbrica anunciada que el ESP32 puede detectar y que puede seleccionarse para configurar la conexión.

**Entrada ADC1**:
Pin analógico que el perfil de placa declara disponible para lectura en el conversor ADC1. Los potenciómetros y fotoresistencias solo se conectan a pines de esta lista.

**Periférico**:
Componente definido en `config.json` con un identificador estable, tipo, rol y mapa de pines. Se pueden usar varios del mismo tipo siempre que haya pines y recursos disponibles.

**Estado observado de un periférico**:
Valor actual informado por la placa: una lectura física para sensores o el estado de salida para actuadores.

**Control manual**:
Acción directa sobre un actuador mientras las automatizaciones están pausadas. No modifica la configuración del proyecto ni simula el valor de un sensor.

**Streaming de sensores**:
Lecturas periódicas que el firmware emite como eventos JSON tanto con las automatizaciones activas como pausadas. Incluye distancia HC-SR04 en cm, DHT11 en °C/%RH y valores ADC crudos.

**Automatización del circuito**:
Regla que observa la lectura de un componente y, cuando se cumple su condición de disparo junto con sus condiciones adicionales, ejecuta una secuencia ordenada de acciones sobre actuadores.

**Terminal de señal**:
Conector de un componente destinado a una lectura o control mediante GPIO. Su asignación determina el cable editable que se conecta al ESP32.

**Terminal de alimentación**:
Conector VCC o GND de un componente. Representa la alimentación eléctrica compartida y no es una conexión editable del circuito.

**RTTTL**:
Notación textual para describir una melodía mediante notas, pausas, octavas y tempo. Se usa para melodías monofónicas reproducibles por un zumbador pasivo.

**Fuente externa compartida**:
Alimentación de 5 V/2 A usada por las cargas que no deben alimentarse desde los GPIO. Todas las masas deben unirse; la capacidad se dimensiona por la suma de corrientes máximas de los componentes.

**Modo de autoría**:
Forma de crear o editar una automatización: formulario, bloques visuales o JSON. El modo no cambia el significado de la regla.

**Borrador JSON de automatización**:
Texto temporal de una automatización mientras se edita en JSON. Solo una regla válida actualiza la configuración del proyecto y puede enviarse a la placa.
