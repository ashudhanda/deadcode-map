
package com.example
import org.springframework.data.jpa.repository.JpaRepository
interface UserRepository : JpaRepository<User, Long>, UserRepositoryCustom {
    fun findByEmail(email: String): String
}
interface UserRepositoryCustom {
    fun searchCustom(q: String): String
}
class UserRepositoryImpl : UserRepositoryCustom {
    override fun searchCustom(q: String): String = customHelper() + q
    private fun customHelper(): String = "c"
    private fun deadImplHelper(): String = "dead"
}
class User(val id: Long = 0, val email: String = "")
class AuditService
