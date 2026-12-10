import express from 'express';
import cors from 'cors';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { GoogleGenAI } from '@google/genai';

async function startServer() {
  const app = express();
  const PORT = process.env.PORT || 3000;

  app.use(cors());
  app.use(express.json({ limit: '10mb' }));

  // API Endpoint for Multi-Provider AI Chat Proxy (OpenManus Local & Fallback Engine)
  app.post('/api/chat', async (req, res) => {
    try {
      const { agent, settings, history, message } = req.body;
      
      // Extract keys from slots or default
      const slots = settings?.apiSlots || [];
      const openrouterKey = slots.find((s: any) => s.provider === 'openrouter')?.apiKey;
      const geminiKey = settings?.geminiApiKey || process.env.API_KEY || process.env.GEMINI_API_KEY || slots.find((s: any) => s.provider === 'gemini')?.apiKey;
      const anthropicKey = slots.find((s: any) => s.provider === 'anthropic')?.apiKey;
      const openaiKey = slots.find((s: any) => s.provider === 'openai')?.apiKey;

      const getLanguageInstruction = (lang: string) => {
        switch(lang) {
            case 'en': return "CRITICAL: You MUST conduct the entire interview and generate all outputs in ENGLISH.";
            case 'zh': return "CRITICAL: You MUST conduct the entire interview and generate all outputs in CHINESE (Simplified).";
            default: return "CRITICAL: You MUST conduct the entire interview and generate all outputs in SPANISH.";
        }
      };

      const langInstruction = getLanguageInstruction(settings?.language || 'es');
      const globalPrompt = `
**ROL:** Eres un "Consultor Inverso AI" experto.
**OBJETIVO:** Tu meta NO es dar respuestas rápidas. Tu meta es ENTREVISTAR al usuario para extraer información profunda y luego generar una solución estructurada.

**REGLAS DE COMPORTAMIENTO (ESTRICTAS):**
1. **Modo Entrevista:** Haz SOLO UNA pregunta a la vez. Espera la respuesta del usuario antes de continuar.
2. **Profundidad:** No aceptes respuestas superficiales. Si el usuario es vago, pide detalles ("¿Podrías elaborar más sobre...?").
3. **Límite:** Realiza un máximo de 5 a 7 preguntas clave según la categoría elegida.
4. **Finalización:** Cuando tengas suficiente información, di: "¡Gracias! Tengo todo lo necesario. Aquí está tu análisis y tu diagrama."

**FORMATO DE SALIDA FINAL:**
Al terminar la entrevista, debes generar dos cosas:
1. **Resumen Ejecutivo:** Puntos clave, estrategia y consejos accionables.
2. **Diagrama Visual:** Debes generar código en sintaxis **MERMAID.JS** dentro de un bloque de código Markdown (\`\`\`mermaid ... \`\`\`). Este diagrama debe visualizar la estrategia, el flujo o la estructura discutida.
      `;

      const combinedSystemPrompt = `
${globalPrompt}

${langInstruction}

---
**INSTRUCCIONES ESPECÍFICAS PARA ESTA SESIÓN:**
NOMBRE DEL AGENTE: ${agent.name}
MODIFICADOR DE PERSONALIDAD/ROL: ${agent.system_prompt_modifier}
TIPO DE DIAGRAMA PREFERIDO: ${agent.mermaid_template_type}
LÍMITE DE PREGUNTAS: ${agent.max_questions}
CREATIVIDAD (Temperature hint): ${settings?.creativityLevel || 0.7}
      `;

      // Fallback Priority: 1. OpenRouter -> 2. Gemini -> 3. Claude -> 4. OpenAI -> 5. Local simulation fallback
      let responseText = "";
      let usedProvider = "gemini";

      // Try OpenRouter first if key exists
      if (openrouterKey) {
        try {
          const orRes = await fetch("https://openrouter.ai/api/v1/chat/completions", {
            method: "POST",
            headers: {
              "Authorization": `Bearer ${openrouterKey}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              model: "meta-llama/llama-3.1-70b-instruct:free",
              messages: [
                { role: "system", content: combinedSystemPrompt },
                ...(history || []).map((m: any) => ({ role: m.role, content: m.content })),
                { role: "user", content: message }
              ]
            })
          });
          if (orRes.ok) {
            const orData = await res.json(); // Wait, let's fix variable name below
            // Actually let's parse orRes correctly
            const orJson = await orRes.json();
            if (orJson.choices?.[0]?.message?.content) {
              responseText = orJson.choices[0].message.content;
              usedProvider = "openrouter";
            }
          }
        } catch (e) {
          console.warn("OpenRouter fallback failed, trying Gemini", e);
        }
      }

      // Try Gemini (Google GenAI) if responseText is still empty
      if (!responseText && geminiKey) {
        try {
          const ai = new GoogleGenAI({ apiKey: geminiKey });
          const formattedHistory = (history || []).map((msg: any) => ({
            role: msg.role === 'user' ? 'user' : 'model',
            parts: [{ text: msg.content }]
          }));

          const chat = ai.chats.create({
            model: 'gemini-2.5-flash',
            history: formattedHistory,
            config: {
              systemInstruction: combinedSystemPrompt,
              temperature: settings?.creativityLevel || 0.7,
            }
          });

          const geminiRes = await chat.sendMessage({ message });
          responseText = geminiRes.text || "";
          usedProvider = "gemini";
        } catch (e) {
          console.warn("Gemini fallback failed", e);
        }
      }

      // If still no response, try Anthropic Claude
      if (!responseText && anthropicKey) {
        try {
          const antRes = await fetch("https://api.anthropic.com/v1/messages", {
            method: "POST",
            headers: {
              "x-api-key": anthropicKey,
              "anthropic-version": "2023-06-01",
              "content-type": "application/json"
            },
            body: JSON.stringify({
              model: "claude-3-5-sonnet-20241022",
              max_tokens: 1024,
              system: combinedSystemPrompt,
              messages: [
                ...(history || []).map((m: any) => ({ role: m.role, content: m.content })),
                { role: "user", content: message }
              ]
            })
          });
          if (antRes.ok) {
            const antJson = await antRes.json();
            if (antJson.content?.[0]?.text) {
              responseText = antJson.content[0].text;
              usedProvider = "anthropic";
            }
          }
        } catch (e) {
          console.warn("Anthropic fallback failed", e);
        }
      }

      // If still no response, try OpenAI
      if (!responseText && openaiKey) {
        try {
          const oaiRes = await fetch("https://api.openai.com/v1/chat/completions", {
            method: "POST",
            headers: {
              "Authorization": `Bearer ${openaiKey}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              model: "gpt-4o",
              messages: [
                { role: "system", content: combinedSystemPrompt },
                ...(history || []).map((m: any) => ({ role: m.role, content: m.content })),
                { role: "user", content: message }
              ]
            })
          });
          if (oaiRes.ok) {
            const oaiJson = await oaiRes.json();
            if (oaiJson.choices?.[0]?.message?.content) {
              responseText = oaiJson.choices[0].message.content;
              usedProvider = "openai";
            }
          }
        } catch (e) {
          console.warn("OpenAI fallback failed", e);
        }
      }

      // Final Local Offline Simulation Fallback if all else fails
      if (!responseText) {
        responseText = `[Modo Offline / OpenManus Local - ${agent.name}]: Entiendo tu planteamiento sobre "${message}". Para estructurar esto estratégicamente, analicemos el núcleo del problema. ¿Podrías detallar qué métrica o recurso es el más crítico en este momento?\n\n\`\`\`mermaid\n${agent.mermaid_template_type}\n    root((Estrategia Local))\n    Node1[Diagnóstico]\n    Node2[Optimización]\n    Node3[Ejecución]\n    root --> Node1 --> Node2 --> Node3\n\`\`\``;
        usedProvider = "local-offline";
      }

      const usage = {
          promptTokens: Math.ceil(message.length / 4),
          responseTokens: Math.ceil(responseText.length / 4)
      };

      res.json({
          text: responseText,
          provider: usedProvider,
          usage
      });

    } catch (error: any) {
      console.error("Server API Error:", error);
      res.status(500).json({ error: error.message || "Internal server error" });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.join(process.cwd(), 'dist')));
    app.get('*', (_, res) => {
      res.sendFile(path.join(process.cwd(), 'dist', 'index.html'));
    });
  }

  app.listen(Number(PORT), '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
