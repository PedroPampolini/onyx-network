package app.onyx.tor.net

import org.json.JSONArray
import org.json.JSONObject

/**
 * JSON canônico da rede de supernós (ADR 0020) — precisa gerar EXATAMENTE os mesmos bytes que
 * Onyx-Backend/src/net/canon.ts (conferido pelos vetores em protocol/test-vectors/v1.json):
 *  - chaves de objeto em ordem crescente (UTF-16, como o sort do JS), só [a-z0-9_];
 *  - números só inteiros seguros (|n| ≤ 2^53-1);
 *  - strings escapadas como o JSON.stringify do ECMAScript (\" \\ \b \f \n \r \t, \u00xx minúsculo para
 *    controles e surrogates soltos; todo o resto literal, inclusive U+2028/2029 e emoji);
 *  - sem espaços.
 */
object Canon {
  private const val MAX_SAFE = 9007199254740991L
  private val KEY_RE = Regex("^[a-z0-9_]{1,32}$")

  class CanonError(msg: String) : IllegalArgumentException(msg)

  fun encode(v: Any?): String = StringBuilder().also { write(it, v) }.toString()

  private fun write(sb: StringBuilder, v: Any?) {
    when (v) {
      null, JSONObject.NULL -> sb.append("null")
      is String -> str(sb, v)
      is Boolean -> sb.append(if (v) "true" else "false")
      is Int, is Long, is Short, is Byte -> {
        val n = (v as Number).toLong()
        if (n > MAX_SAFE || n < -MAX_SAFE) throw CanonError("número fora do intervalo seguro")
        sb.append(n)
      }
      is Double, is Float -> {
        val d = (v as Number).toDouble()
        if (d != Math.floor(d) || d.isInfinite() || Math.abs(d) > MAX_SAFE) throw CanonError("número não inteiro")
        sb.append(d.toLong())
      }
      is JSONArray -> {
        sb.append('[')
        for (i in 0 until v.length()) {
          if (i > 0) sb.append(',')
          write(sb, v.opt(i))
        }
        sb.append(']')
      }
      is JSONObject -> {
        sb.append('{')
        val keys = v.keys().asSequence().toList().sorted()
        keys.forEachIndexed { i, k ->
          if (!KEY_RE.matches(k)) throw CanonError("chave inválida")
          if (i > 0) sb.append(',')
          str(sb, k)
          sb.append(':')
          write(sb, v.opt(k))
        }
        sb.append('}')
      }
      else -> throw CanonError("tipo não suportado: ${v.javaClass.simpleName}")
    }
  }

  private fun str(sb: StringBuilder, s: String) {
    sb.append('"')
    var i = 0
    while (i < s.length) {
      val c = s[i]
      when {
        c == '"' -> sb.append("\\\"")
        c == '\\' -> sb.append("\\\\")
        c == '\b' -> sb.append("\\b")
        c == '\u000C' -> sb.append("\\f")
        c == '\n' -> sb.append("\\n")
        c == '\r' -> sb.append("\\r")
        c == '\t' -> sb.append("\\t")
        c < ' ' -> sb.append("\\u").append(hex4(c))
        Character.isHighSurrogate(c) && i + 1 < s.length && Character.isLowSurrogate(s[i + 1]) -> {
          sb.append(c).append(s[i + 1])
          i++
        }
        Character.isSurrogate(c) -> sb.append("\\u").append(hex4(c)) // surrogate solto (JSON.stringify bem-formado)
        else -> sb.append(c)
      }
      i++
    }
    sb.append('"')
  }

  private fun hex4(c: Char) = Integer.toHexString(c.code).padStart(4, '0')
}
