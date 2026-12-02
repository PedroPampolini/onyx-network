package app.onyx.tor.net

import app.onyx.tor.identity.Crypto
import org.json.JSONObject

/**
 * Registros da rede (ADR 0020) — idênticos a Onyx-Backend/src/net/records.ts:
 *   { v:1, type, author, ts, body, sig }
 *   sig = Ed25519(raiz, "onyx-rec-v1|" + canon({v,type,author,ts,body}))
 * Todo registro é público e assinado pelo autor, ou cifrado pelo aparelho (backup).
 */
object NetRecords {
  private val B64_32 = Regex("^[A-Za-z0-9_-]{43}$")

  private fun base(rec: JSONObject) = JSONObject()
    .put("v", rec.opt("v")).put("type", rec.opt("type")).put("author", rec.opt("author"))
    .put("ts", rec.opt("ts")).put("body", rec.opt("body"))

  fun signedBytes(rec: JSONObject): ByteArray = ("onyx-rec-v1|" + Canon.encode(base(rec))).toByteArray(Charsets.UTF_8)

  fun sign(seed: ByteArray, type: String, ts: Long, body: JSONObject): JSONObject {
    val rec = JSONObject().put("v", 1).put("type", type).put("author", Crypto.b64(Crypto.publicKey(seed))).put("ts", ts).put("body", body)
    return rec.put("sig", Crypto.b64(Crypto.sign(seed, signedBytes(rec))))
  }

  /** SHA-256 do JSON canônico completo (com sig): é o que o `prev` da entrada seguinte aponta. */
  fun hash(rec: JSONObject): String = Crypto.b64(Crypto.sha256(Canon.encode(rec).toByteArray(Charsets.UTF_8)))

  /** Formato e assinatura (a validação completa de cada tipo é do supernó; aqui o app confere a autoria). */
  fun verify(rec: JSONObject): Boolean = try {
    val keys = rec.keys().asSequence().toSet()
    keys == setOf("v", "type", "author", "ts", "body", "sig") &&
      rec.optInt("v") == 1 &&
      rec.opt("type") is String &&
      rec.optJSONObject("body") != null &&
      rec.optLong("ts", -1) > 0 &&
      B64_32.matches(rec.optString("author")) &&
      Crypto.verify(Crypto.unb64(rec.getString("author")), signedBytes(rec), Crypto.unb64(rec.getString("sig")))
  } catch (_: Exception) {
    false
  }

  /** Rótulo da chave no DHT de cada tipo (igual ao supernó). */
  fun label(type: String, author: String): String = when (type) {
    "head", "entry" -> "log:$author"
    "backup" -> "backup:$author"
    else -> "$type:$author"
  }

  /** Rótulo da chave no DHT a partir do registro (nome e imagem dependem do corpo). */
  fun labelOf(rec: JSONObject): String {
    val type = rec.getString("type")
    val body = rec.getJSONObject("body")
    return when (type) {
      "name" -> "name:" + body.getString("name")
      "blob" -> "blob:" + blobHash(body.getString("data"))
      "ref" -> "refs:" + body.getString("to")
      else -> label(type, rec.getString("author"))
    }
  }

  /** Endereço de uma imagem: SHA-256 dos BYTES (não do base64), em base64url. */
  fun blobHash(dataB64: String): String = Crypto.b64(Crypto.sha256(Crypto.unb64(dataB64)))

  fun dhtKey(label: String): ByteArray = Crypto.sha256(label.toByteArray(Charsets.UTF_8))

  /** Versão para escolher o mais novo entre réplicas: seq da cabeça, ts do backup. */
  fun version(rec: JSONObject): Long = when (rec.optString("type")) {
    "head" -> rec.optJSONObject("body")?.optLong("seq") ?: 0
    else -> rec.optLong("ts")
  }
}

/** Registro público de um supernó (`{v,key,addr,name,ver,ts,sig}`), assinado pela chave dele. */
class NodeRec private constructor(val json: JSONObject, val key: String, val addr: String, val name: String, val ts: Long) {
  val id: ByteArray = Crypto.sha256(Crypto.unb64(key))

  companion object {
    private val ONION = Regex("^[a-z2-7]{56}$")
    private val NAME = Regex("^[\\p{L}\\p{N} _.-]{1,32}$")

    fun signedBytes(j: JSONObject): ByteArray {
      val base = JSONObject().put("v", j.opt("v")).put("key", j.opt("key")).put("addr", j.opt("addr"))
        .put("name", j.opt("name")).put("ver", j.opt("ver")).put("ts", j.opt("ts"))
      return ("onyx-node-v1|" + Canon.encode(base)).toByteArray(Charsets.UTF_8)
    }

    /** null = inválido. O app só aceita endereços .onion (o modo direto é só para testes do supernó). */
    fun parse(j: JSONObject?): NodeRec? = try {
      if (j == null || j.keys().asSequence().toSet() != setOf("v", "key", "addr", "name", "ver", "ts", "sig")) null
      else if (j.optInt("v") != 1 || !j.optString("ver").startsWith("onyx-net/")) null
      else if (!ONION.matches(j.optString("addr")) || !NAME.matches(j.optString("name"))) null
      else {
        val key = Crypto.unb64(j.getString("key"))
        if (key.size == 32 && j.optLong("ts", -1) > 0 && Crypto.verify(key, signedBytes(j), Crypto.unb64(j.getString("sig"))))
          NodeRec(j, j.getString("key"), j.getString("addr"), j.getString("name"), j.getLong("ts"))
        else null
      }
    } catch (_: Exception) {
      null
    }

    fun challengeBytes(nonce: String, addr: String) = "onyx-node-chal-v1|$nonce|$addr".toByteArray(Charsets.US_ASCII)
  }
}

/** Distância XOR do Kademlia. */
object Xor {
  /** <0 se `a` está mais perto de `target` que `b`. */
  fun cmp(target: ByteArray, a: ByteArray, b: ByteArray): Int {
    for (i in 0 until 32) {
      val da = (target[i].toInt() xor a[i].toInt()) and 0xff
      val db = (target[i].toInt() xor b[i].toInt()) and 0xff
      if (da != db) return da - db
    }
    return 0
  }

  fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }
}
