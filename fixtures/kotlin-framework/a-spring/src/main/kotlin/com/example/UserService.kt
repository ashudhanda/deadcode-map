
package com.example
import org.springframework.stereotype.Service
import org.springframework.beans.factory.annotation.Value
@Service
class UserService(
    private val repo: UserRepository,
    private val unusedInjected: AuditService,
    @Value("\${app.name}") private val appName: String
) {
    fun find(email: String): String = repo.findByEmail(email) + appName + helper()
    private fun helper(): String = "h"
    private fun deadServiceHelper(): String = "dead"
}
