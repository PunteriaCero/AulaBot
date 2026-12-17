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

## Perfiles y proyectos

**Perfil local**: Nombre e imagen que organizan los proyectos de una persona dentro de un navegador. No es una cuenta, no verifica identidad ni protege el acceso frente a otras personas que usan ese navegador.
_Avoid_: Cuenta, usuario (cuando se refiere a una identidad autenticada)

**Perfil anónimo**: Perfil local que comienza sin un nombre personal ni identidad verificada y permite organizar proyectos antes de que alguien elija un nombre.
_Avoid_: Cuenta de invitado

**Imagen de perfil**: Avatar o imagen propia que representa visualmente un perfil local y se mantiene separada de los proyectos.
_Avoid_: Imagen del proyecto

**Proyecto local**: Proyecto editable asociado a un perfil local y organizado en su biblioteca dentro del navegador actual.
_Avoid_: Proyecto compartido, proyecto en la nube

## Hardware y circuitos

**Familia de chip**:
Variante de SoC ESP32, como ESP32, ESP32-S2, ESP32-S3, ESP32-C3 o ESP32-C6. La familia identifica el chip, no la distribución física de una placa de desarrollo.

**Dispositivo virtual**:
Representación simulada de un dispositivo que permite probar interacciones de la PWA sin ejecutar el firmware ni conectar una placa física.

**Firmware emulado**:
Firmware real ejecutado en un emulador de la arquitectura del chip. Permite observar su comunicación serie, pero no equivale a disponer de la placa y sus periféricos físicos.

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
Enlace USB entre la PWA y la placa ESP32 para enviar comandos y recibir respuestas. Se usa también para la configuración inicial de la red inalámbrica y para actualizar el firmware.

**Conexión Wi-Fi**:
Enlace inalámbrico que establece el ESP32 con una red local mediante un punto de acceso. No implica por sí sola que la PWA esté conectada a la placa.

**Conexión Wi-Fi local PWA–ESP32**:
Enlace directo por la red local entre la PWA y una placa ESP32 ya conectada a Wi-Fi. Permite controlar la placa sin USB; no usa nube ni servidor intermedio.

**Código de emparejamiento**:
Secreto individual de una placa que autoriza a la PWA a enviar comandos por la conexión Wi-Fi local.

**Controlador activo**:
Única conexión autorizada para modificar el estado de una placa en un momento dado. La autorización se libera al desconectarse o al vencer su concesión temporal.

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

**Acuse de orden**:
Confirmación de que la placa atendió una instrucción. No representa una medición ni garantiza que un efecto físico temporizado haya terminado.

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
